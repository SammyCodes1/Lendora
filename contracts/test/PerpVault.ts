import { expect } from "chai";
import { ethers } from "hardhat";
import { parseUnits } from "ethers";

const BTC_FEED = ethers.id("BTC-USD");
const PRICE = 60_000n * 10n ** 8n;

describe("PerpVault", function () {
  async function deployFixture() {
    const [owner, lp, trader, liquidator] = await ethers.getSigners();
    const Token = await ethers.getContractFactory("MockStablecoin");
    const usdc = await Token.deploy("USD Coin", "USDC");
    const Pyth = await ethers.getContractFactory("MockPyth");
    const pyth = await Pyth.deploy();
    const Vault = await ethers.getContractFactory("PerpVault");
    const vault = await Vault.deploy(await usdc.getAddress(), await pyth.getAddress(), BTC_FEED);

    const setPrice = async (price: bigint) => {
      await pyth.setPrice(BTC_FEED, price, -8, (await ethers.provider.getBlock("latest"))!.timestamp + 10);
    };
    await setPrice(PRICE);

    const mint = async (who: typeof lp, amount: bigint) => {
      await usdc.mint(who.address, amount);
      await usdc.connect(who).approve(await vault.getAddress(), amount);
    };

    return { owner, lp, trader, liquidator, usdc, pyth, vault, setPrice, mint };
  }

  it("opens a 3x long only against vault liquidity and pays the fee to insurance", async function () {
    const { lp, trader, usdc, vault, mint } = await deployFixture();
    await mint(lp, parseUnits("100000", 6));
    await vault.connect(lp).depositLiquidity(parseUnits("100000", 6));

    const margin = parseUnits("1000", 6);
    await mint(trader, parseUnits("2000", 6));
    await vault.connect(trader).openPosition(true, margin, 3, []);

    const position = await vault.positions(trader.address);
    expect(position.open).to.equal(true);
    expect(position.notional).to.equal(margin * 3n * 100n);
    expect(await vault.insurance()).to.equal((position.notional * 5n) / 10_000n / 100n);
    expect(await usdc.balanceOf(trader.address)).to.equal(parseUnits("2000", 6) - margin - (await vault.insurance()));
  });

  it("rejects leverage above 3x and open interest the vault cannot cover", async function () {
    const { lp, trader, vault, mint } = await deployFixture();
    await mint(lp, parseUnits("1000", 6));
    await vault.connect(lp).depositLiquidity(parseUnits("1000", 6));
    await mint(trader, parseUnits("10000", 6));
    await expect(vault.connect(trader).openPosition(true, parseUnits("100", 6), 4, [])).to.be.revertedWithCustomError(
      vault,
      "BadLeverage",
    );
    await expect(vault.connect(trader).openPosition(true, parseUnits("1001", 6), 3, [])).to.be.revertedWithCustomError(
      vault,
      "OpenInterestCap",
    );
  });

  it("pays a winning long from LP liquidity and keeps the close fee", async function () {
    const { lp, trader, usdc, vault, mint, setPrice } = await deployFixture();
    await mint(lp, parseUnits("100000", 6));
    await vault.connect(lp).depositLiquidity(parseUnits("100000", 6));
    const margin = parseUnits("1000", 6);
    await mint(trader, margin * 2n);
    await vault.connect(trader).openPosition(true, margin, 3, []);
    const openedAt = (await ethers.provider.getBlock("latest"))!.timestamp;
    const before = await usdc.balanceOf(trader.address);

    await setPrice((PRICE * 110n) / 100n);
    await vault.connect(trader).closePosition([]);
    const closedAt = (await ethers.provider.getBlock("latest"))!.timestamp;

    const notional = margin * 3n * 100n;
    const profit = parseUnits("300", 6);
    const closeFee = (notional * 5n) / 10_000n / 100n;
    const funding = (notional * 10n * BigInt(closedAt - openedAt)) / 3600n / 10_000n / 100n;
    expect(await usdc.balanceOf(trader.address)).to.equal(before + margin + profit - closeFee - funding);
    expect(await vault.liquidity()).to.equal(parseUnits("100000", 6) - profit + funding);
  });

  it("liquidates a long after a large drop and pays the liquidator from remaining equity", async function () {
    const { lp, trader, liquidator, usdc, vault, mint, setPrice } = await deployFixture();
    await mint(lp, parseUnits("100000", 6));
    await vault.connect(lp).depositLiquidity(parseUnits("100000", 6));
    await mint(trader, parseUnits("1002", 6));
    await vault.connect(trader).openPosition(true, parseUnits("1000", 6), 3, []);

    await setPrice((PRICE * 75n) / 100n);
    await vault.connect(liquidator).liquidate(trader.address, []);
    expect((await vault.positions(trader.address)).open).to.equal(false);
    expect(await usdc.balanceOf(liquidator.address)).to.be.gt(0n);
  });

  it("charges crowded longs funding into LP liquidity", async function () {
    const { lp, trader, vault, mint, setPrice } = await deployFixture();
    await mint(lp, parseUnits("100000", 6));
    await vault.connect(lp).depositLiquidity(parseUnits("100000", 6));
    const margin = parseUnits("1000", 6);
    await mint(trader, margin * 2n);
    await vault.connect(trader).openPosition(true, margin, 3, []);
    const openedAt = (await ethers.provider.getBlock("latest"))!.timestamp;

    await ethers.provider.send("evm_increaseTime", [60 * 60]);
    await ethers.provider.send("evm_mine", []);
    await setPrice(PRICE);
    await vault.connect(trader).closePosition([]);
    const closedAt = (await ethers.provider.getBlock("latest"))!.timestamp;

    const notional = margin * 3n * 100n;
    const funding = (notional * 10n * BigInt(closedAt - openedAt)) / 3600n / 10_000n / 100n;
    const closeFee = (notional * 5n) / 10_000n / 100n;
    expect(await vault.liquidity()).to.equal(parseUnits("100000", 6) + funding);
    expect(await vault.insurance()).to.equal((notional * 5n) / 10_000n / 100n + closeFee);
  });
});
