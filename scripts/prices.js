import { getEventEmitter } from './event_bus.js';
import { isEmpty } from './misc.js';
import { cMarket, fillCurrencySelect } from './settings.js';

/**
 * AlphaSwap API base path for TLS market data.
 *
 * AlphaSwap does not send CORS headers, so browsers cannot call
 * `https://swap.alphapool.tech` directly. The wallet requests this
 * same-origin path instead, and the web server proxies it:
 * - Dev: `devServer.proxy` in `webpack.dev.js`
 * - Prod: a reverse-proxy location (`/alphaswap/` -> `https://swap.alphapool.tech/`)
 */
export const ALPHASWAP_API_BASE = '/alphaswap/api/v1';

/** The AlphaSwap market (base/quote) that we track for the TLS price */
export const ALPHASWAP_MARKET = 'TLS/USDT';

/** Candle period (seconds) and count used to compute 24h change and volume */
const CANDLE_PERIOD = 3600;
const CANDLE_LIMIT = 24;

/** AlphaSwap prices and volumes are integers in minor units of the quote asset */
const DEFAULT_QUOTE_DECIMALS = 6;

/**
 * The generic market data source template, used to build site-specific classes
 */
export class MarketSource {
    /** The storage object for raw market data */
    cData = {};

    /** The name of the market source */
    strName = '';

    /** The customised API endpoint of the market source */
    strEndpoint = '';

    /**
     * Ensure a market data cache exists, if not, fetch it and resume
     */
    async ensureCacheExists() {
        if (!this.cData || !Object.keys(this.cData).length) await this.fetch();
    }

    /**
     * Fetches the raw market source data
     * @returns {Promise<object>}
     */
    async fetch() {
        try {
            const res = await fetch(this.strEndpoint);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return (this.cData = await res.json());
        } catch (e) {
            console.warn(`${this.strName}: Failed to fetch prices!`);
            console.warn(e);
            return null;
        }
    }
}

/**
 * Fetch and parse a JSON endpoint, throwing on non-2xx responses
 * @param {string} url
 * @returns {Promise<object>}
 */
async function fetchJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return await res.json();
}

/**
 * The AlphaSwap market data source (TLS/USDT last trade).
 *
 * AlphaSwap only quotes TLS against USDT, so the only supported display
 * currency is USD (USDT is treated as 1:1 with USD).
 */
export class AlphaSwap extends MarketSource {
    constructor() {
        super();
        this.strName = 'AlphaSwap';
        this.strEndpoint = `${ALPHASWAP_API_BASE}/markets/${ALPHASWAP_MARKET}`;
        this.strCandlesEndpoint = `${this.strEndpoint}/candles?period=${CANDLE_PERIOD}&limit=${CANDLE_LIMIT}`;
    }

    /**
     * Fetches the TLS/USDT last trade (and, when available, 24h change/volume)
     * @returns {Promise<{price: number, change24h: number|null, volume24h: number|null, currencies: Object<string, number>}|null>}
     */
    async fetch() {
        try {
            const [market, candlesData] = await Promise.all([
                fetchJson(this.strEndpoint),
                // Candles are optional: the price still works without them
                fetchJson(this.strCandlesEndpoint).catch((e) => {
                    console.warn(`${this.strName}: Failed to fetch candles`);
                    console.warn(e);
                    return null;
                }),
            ]);

            const quoteDecimals = Number(
                candlesData?.quote_decimals ?? DEFAULT_QUOTE_DECIMALS
            );
            const divisor = 10 ** quoteDecimals;

            const price = Number(market?.last_trade) / divisor;
            if (!Number.isFinite(price) || price <= 0) {
                throw new Error('AlphaSwap returned no valid last trade');
            }

            let change24h = null;
            let volume24h = null;
            const candles = candlesData?.candles || [];
            if (candles.length) {
                const open24h = Number(candles[0].open) / divisor;
                if (open24h > 0) {
                    change24h = ((price - open24h) / open24h) * 100;
                }
                volume24h =
                    candles.reduce(
                        (sum, c) => sum + Number(c.quote_volume || 0),
                        0
                    ) / divisor;
            }

            return (this.cData = {
                price,
                change24h,
                volume24h,
                // Display currencies -> price. AlphaSwap only quotes in USDT.
                currencies: { usd: price },
            });
        } catch (e) {
            console.warn(`${this.strName}: Failed to fetch prices!`);
            console.warn(e);
            return null;
        }
    }

    /**
     * Get the price in a specific display currency
     * @param {string} strCurrency - The display currency (only 'usd' is supported)
     * @return {Promise<number>}
     */
    async getPrice(strCurrency) {
        await this.ensureCacheExists();
        return this.cData?.currencies?.[strCurrency] || 0;
    }

    /**
     * Get a list of the supported display currencies
     * @returns {Promise<Array<string>>} - A list of supported display currencies
     */
    async getCurrencies() {
        await this.ensureCacheExists();
        return Object.keys(this.cData?.currencies || {});
    }
}

/**
 * Refreshes market data from the user's data source, then re-renders currency options and price displays
 */
export async function refreshPriceDisplay() {
    // Refresh our price data, and if successful, update the UI
    if (!isEmpty(await cMarket.fetch())) {
        // Update the currency customisation menu from the selected data source
        await fillCurrencySelect();

        // Update price values
        getEventEmitter().emit('balance-update');
    }
}
