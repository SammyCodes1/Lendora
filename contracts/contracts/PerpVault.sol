// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IPyth} from "@pythnetwork/pyth-sdk-solidity/IPyth.sol";
import {PythStructs} from "@pythnetwork/pyth-sdk-solidity/PythStructs.sol";

/// @title Lendora PerpVault
/// @notice One BTC-USD perpetual. USDC margin only. Max 3x. The vault is the
///         counterparty. Isolated from the lending pool.
contract PerpVault is Ownable, ReentrancyGuard {
    uint256 public constant MAX_LEVERAGE = 3;
    uint256 public constant FEE_BPS = 5;
    uint256 public constant MAINTENANCE_BPS = 1_000;
    uint256 public constant MAX_FUNDING_BPS_PER_HOUR = 10;
    uint256 public constant BPS = 10_000;
    uint256 public constant HOUR = 1 hours;
    uint256 public constant USDC_SCALE = 1e6;
    uint256 public constant PRICE_SCALE = 1e8;
    uint256 public constant FUNDING_SCALE = 1e18;
    uint256 public constant LIQUIDATOR_BONUS_BPS = 500;

    IERC20 public immutable usdc;
    IPyth public immutable pyth;
    bytes32 public immutable btcPriceId;

    uint256 public maxStaleness = 60;
    bool public paused;

    uint256 public liquidity;
    uint256 public insurance;
    uint256 public totalShares;
    uint256 public longOpenInterest;
    uint256 public shortOpenInterest;
    uint256 public lastFundingTime;
    int256 public fundingIndex;

    mapping(address => uint256) public sharesOf;

    struct Position {
        bool isLong;
        uint256 notional;
        uint256 margin;
        uint256 entryPrice;
        int256 fundingIndex;
        bool open;
    }

    mapping(address => Position) public positions;

    event LiquidityDeposited(address indexed lp, uint256 amount, uint256 shares);
    event LiquidityWithdrawn(address indexed lp, uint256 amount, uint256 shares);
    event PositionOpened(address indexed trader, bool isLong, uint256 notional, uint256 margin, uint256 price);
    event PositionClosed(address indexed trader, int256 pnl, uint256 payout);
    event PositionLiquidated(address indexed trader, address indexed liquidator, uint256 bonus);
    event FundingAccrued(int256 index, uint256 timestamp);

    error Paused();
    error ZeroAmount();
    error BadLeverage();
    error PositionOpen();
    error NoPosition();
    error NotLiquidatable();
    error OpenInterestCap();
    error InsolventWithdraw();
    error StaleOrBadPrice();

    constructor(address usdc_, address pyth_, bytes32 btcPriceId_) Ownable(msg.sender) {
        require(usdc_ != address(0) && pyth_ != address(0) && btcPriceId_ != bytes32(0), "PerpVault: zero config");
        usdc = IERC20(usdc_);
        pyth = IPyth(pyth_);
        btcPriceId = btcPriceId_;
        lastFundingTime = block.timestamp;
    }

    function setPaused(bool next) external onlyOwner {
        paused = next;
    }

    function setMaxStaleness(uint256 seconds_) external onlyOwner {
        require(seconds_ > 0 && seconds_ <= 1 hours, "PerpVault: staleness");
        maxStaleness = seconds_;
    }

    function depositLiquidity(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        _pull(msg.sender, amount);
        uint256 minted = totalShares == 0 || liquidity == 0 ? amount : (amount * totalShares) / liquidity;
        if (minted == 0) revert ZeroAmount();
        liquidity += amount;
        totalShares += minted;
        sharesOf[msg.sender] += minted;
        emit LiquidityDeposited(msg.sender, amount, minted);
    }

    function withdrawLiquidity(uint256 shareAmount) external nonReentrant {
        if (shareAmount == 0 || shareAmount > sharesOf[msg.sender]) revert ZeroAmount();
        uint256 amount = (shareAmount * liquidity) / totalShares;
        if (amount == 0) revert ZeroAmount();
        sharesOf[msg.sender] -= shareAmount;
        totalShares -= shareAmount;
        liquidity -= amount;
        _solvencyCheck();
        _pay(msg.sender, amount);
        emit LiquidityWithdrawn(msg.sender, amount, shareAmount);
    }

    function openPosition(
        bool isLong,
        uint256 margin,
        uint8 leverage,
        bytes[] calldata priceUpdate
    ) external payable nonReentrant {
        if (paused) revert Paused();
        if (margin == 0) revert ZeroAmount();
        if (leverage < 1 || leverage > MAX_LEVERAGE) revert BadLeverage();
        if (positions[msg.sender].open) revert PositionOpen();

        _accrue();
        uint256 price = _price(priceUpdate);
        uint256 notional = margin * leverage * (PRICE_SCALE / USDC_SCALE);
        uint256 fee = (notional * FEE_BPS) / BPS / (PRICE_SCALE / USDC_SCALE);
        _pull(msg.sender, margin + fee);
        insurance += fee;

        if (isLong) longOpenInterest += notional;
        else shortOpenInterest += notional;
        _solvencyCheck();

        positions[msg.sender] = Position({
            isLong: isLong,
            notional: notional,
            margin: margin,
            entryPrice: price,
            fundingIndex: fundingIndex,
            open: true
        });
        emit PositionOpened(msg.sender, isLong, notional, margin, price);
    }

    function closePosition(bytes[] calldata priceUpdate) external payable nonReentrant {
        Position memory position = positions[msg.sender];
        if (!position.open) revert NoPosition();
        _accrue();
        uint256 price = _price(priceUpdate);
        _settleFunding(msg.sender);
        position = positions[msg.sender];

        int256 pnl = _bookedPnl(position, price);
        uint256 fee = (position.notional * FEE_BPS) / BPS / (PRICE_SCALE / USDC_SCALE);
        _bookPnl(pnl);
        int256 equity = int256(position.margin) + pnl;
        _reduceInterest(position);
        delete positions[msg.sender];

        uint256 payout;
        if (equity > int256(fee)) {
            insurance += fee;
            payout = uint256(equity) - fee;
            _pay(msg.sender, payout);
        } else if (equity > 0) {
            insurance += uint256(equity);
        }
        emit PositionClosed(msg.sender, pnl, payout);
    }

    function liquidate(address trader, bytes[] calldata priceUpdate) external payable nonReentrant {
        Position memory position = positions[trader];
        if (!position.open) revert NoPosition();
        _accrue();
        uint256 price = _price(priceUpdate);
        _settleFunding(trader);
        position = positions[trader];
        int256 pnl = _bookedPnl(position, price);
        int256 equity = int256(position.margin) + pnl;
        uint256 maintenance = (position.notional * MAINTENANCE_BPS) / BPS / (PRICE_SCALE / USDC_SCALE);
        if (equity >= int256(maintenance)) revert NotLiquidatable();

        _bookPnl(pnl);
        _reduceInterest(position);
        delete positions[trader];
        uint256 bonus;
        if (equity > 0) {
            bonus = uint256(equity) * LIQUIDATOR_BONUS_BPS / BPS;
            insurance += uint256(equity) - bonus;
            if (bonus > 0) _pay(msg.sender, bonus);
        }
        emit PositionLiquidated(trader, msg.sender, bonus);
    }

    function markPrice(bytes[] calldata priceUpdate) external payable returns (uint256) {
        return _price(priceUpdate);
    }

    function viewMarkPrice() external view returns (uint256) {
        PythStructs.Price memory pythPrice = pyth.getPriceNoOlderThan(btcPriceId, maxStaleness);
        return _normalize(pythPrice);
    }

    function positionEquity(address trader, uint256 price) external view returns (int256) {
        Position memory position = positions[trader];
        if (!position.open) return 0;
        int256 funding = _pendingFunding(position);
        return int256(position.margin) + _pnl(position, price) - funding;
    }

    function _accrue() private {
        uint256 elapsed = block.timestamp - lastFundingTime;
        if (elapsed == 0) return;
        uint256 total = longOpenInterest + shortOpenInterest;
        if (total > 0) {
            int256 skew = int256(longOpenInterest) - int256(shortOpenInterest);
            int256 rateBps = (skew * int256(MAX_FUNDING_BPS_PER_HOUR)) / int256(total);
            int256 delta = rateBps
                * int256(elapsed)
                * int256(FUNDING_SCALE)
                / int256(HOUR)
                / int256(BPS)
                / int256(PRICE_SCALE / USDC_SCALE);
            fundingIndex += delta;
        }
        lastFundingTime = block.timestamp;
        emit FundingAccrued(fundingIndex, block.timestamp);
    }

    function _pendingFunding(Position memory position) private view returns (int256) {
        int256 delta = fundingIndex - position.fundingIndex;
        int256 payment = int256(position.notional) * delta / int256(FUNDING_SCALE);
        return position.isLong ? payment : -payment;
    }

    function _settleFunding(address trader) private {
        Position storage position = positions[trader];
        int256 payment = _pendingFunding(position);
        position.fundingIndex = fundingIndex;
        if (payment > 0) {
            uint256 due = uint256(payment);
            uint256 paid = due > position.margin ? position.margin : due;
            position.margin -= paid;
            liquidity += paid;
        } else if (payment < 0) {
            uint256 credit = uint256(-payment);
            if (credit > liquidity) credit = liquidity;
            liquidity -= credit;
            position.margin += credit;
        }
    }

    function _pnl(Position memory position, uint256 price) private pure returns (int256) {
        int256 move = int256(price) - int256(position.entryPrice);
        int256 pnl = int256(position.notional) * move / int256(position.entryPrice);
        pnl = pnl / int256(PRICE_SCALE / USDC_SCALE);
        return position.isLong ? pnl : -pnl;
    }

    function _bookedPnl(Position memory position, uint256 price) private view returns (int256 pnl) {
        pnl = _pnl(position, price);
        if (pnl > 0 && uint256(pnl) > liquidity) pnl = int256(liquidity);
    }

    function _bookPnl(int256 pnl) private {
        if (pnl > 0) {
            uint256 profit = uint256(pnl);
            if (profit > liquidity) profit = liquidity;
            liquidity -= profit;
        } else if (pnl < 0) {
            liquidity += uint256(-pnl);
        }
    }

    function _reduceInterest(Position memory position) private {
        if (position.isLong) longOpenInterest -= position.notional;
        else shortOpenInterest -= position.notional;
    }

    function _solvencyCheck() private view {
        uint256 larger = longOpenInterest > shortOpenInterest ? longOpenInterest : shortOpenInterest;
        if (larger > liquidity * MAX_LEVERAGE * (PRICE_SCALE / USDC_SCALE)) revert OpenInterestCap();
    }

    function _price(bytes[] calldata priceUpdate) private returns (uint256) {
        if (priceUpdate.length > 0) {
            uint256 fee = pyth.getUpdateFee(priceUpdate);
            if (msg.value < fee) revert StaleOrBadPrice();
            pyth.updatePriceFeeds{value: fee}(priceUpdate);
            if (msg.value > fee) {
                payable(msg.sender).transfer(msg.value - fee);
            }
        }
        PythStructs.Price memory pythPrice = pyth.getPriceNoOlderThan(btcPriceId, maxStaleness);
        return _normalize(pythPrice);
    }

    function _normalize(PythStructs.Price memory pythPrice) private pure returns (uint256) {
        if (pythPrice.price <= 0 || pythPrice.expo > 0) revert StaleOrBadPrice();
        uint256 raw = uint256(uint64(pythPrice.price));
        uint32 expo = uint32(-pythPrice.expo);
        if (expo == 8) return raw;
        if (expo > 8) return raw / (10 ** (expo - 8));
        return raw * (10 ** (8 - expo));
    }

    function _pull(address from, uint256 amount) private {
        uint256 before = usdc.balanceOf(address(this));
        require(usdc.transferFrom(from, address(this), amount), "PerpVault: transfer");
        if (usdc.balanceOf(address(this)) - before != amount) revert ZeroAmount();
    }

    function _pay(address to, uint256 amount) private {
        require(usdc.transfer(to, amount), "PerpVault: pay");
    }
}
