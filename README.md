# Deriv Trading Bot

A self-hosted, visual trading-bot builder on the Deriv WebSocket API. Drag-and-drop
strategy building with Blockly, an interactive SmartCharts chart, automated strategy
execution, and dashboard/tutorials.

> **Note:** Unlike the other templates in this repo (Rise/Fall, Accumulators, Digits)
> which are **Next.js** apps, the bot is a **[Rsbuild](https://rsbuild.dev) + React
> Router** single-page app. The commands, build output, and environment variables
> below differ accordingly.

## Prerequisites

- Node.js 18.18 or later

## Step 1: Register Your App ID

1. Log in to your Deriv account and go to the [API Token page](https://app.deriv.com/account/api-token) to create a token with the required scopes.
2. Navigate to [App Registration](https://developers.deriv.com/dashboard/) and register a new application.
3. Set the **Redirect URI** to the URL where you will host this app (e.g. `http://localhost:4003` for local development).
4. Copy the **App ID** shown after registration — you will need it in the next step.

## Step 2: Configure `.env`

Copy `.env.example` to `.env` and fill in your values:

```bash
cp .env.example .env
```

```env
# Required: Deriv app id — drives OAuth login/sign-up and WebSocket connections.
NEXT_PUBLIC_DERIV_APP_ID=your_app_id_here

# Optional: environment + affiliate attribution.
NEXT_PUBLIC_DERIV_ENV=production
NEXT_PUBLIC_DERIV_REFERRAL_LINK=your_referral_link_here

# Optional: Google Drive integration (leave blank to disable).
GD_CLIENT_ID=
GD_APP_ID=
GD_API_KEY=
```

| Variable | Description |
|---|---|
| `NEXT_PUBLIC_DERIV_APP_ID` | Deriv app id issued for your registered app. Drives OAuth login/sign-up and WebSocket connections. Without it, Log in / Sign up stay disabled. |
| `NEXT_PUBLIC_DERIV_ENV` | `production` for live Deriv endpoints; `preview` (or `staging`) for staging. Read by both the bot's URL resolver and `@deriv/core` for OAuth. |
| `NEXT_PUBLIC_DERIV_REFERRAL_LINK` | Affiliate referral link — appended as `affiliate_token` / `utm_campaign` on OAuth (optional). |
| `GD_CLIENT_ID` / `GD_APP_ID` / `GD_API_KEY` | Google Drive integration credentials for saving/loading strategies (optional). |

> These variables are injected at **build time** via Rsbuild's `source.define`
> (see `rsbuild.config.ts`), so re-build after changing them.

## Branding (`brand.config.json`)

The App Builder also writes branding into `brand.config.json`. Relevant `platform` keys:

| Key | Description |
|---|---|
| `platform.name` | In-app display name (header, tab title, favicon). Set in App Builder Customise. Overridden by `NEXT_PUBLIC_DERIV_APP_NAME` when that env var is set. |
| `platform.show_name` | `true` (default) shows the name next to the logo on desktop; `false` hides it |

Tab title and favicon use `NEXT_PUBLIC_DERIV_APP_NAME` when set, otherwise `platform.name` (with a generic fallback), and are not blanked when `show_name` is false. OAuth/consent registration name is separate and is not written into these fields by App Builder.

## Step 3: Local Development

```bash
npm install
npm run dev
```

The app is available at `http://localhost:4003`. (`npm install` and `npm run dev`
also regenerate brand CSS — see Branding below.)

### API Login with a Personal Access Token

Register a **PAT** application in the [Deriv developer dashboard](https://developers.deriv.com/dashboard/)
and set `NEXT_PUBLIC_DERIV_PAT_APP_ID` to its public application ID before starting or building the app.
Use `NEXT_PUBLIC_DERIV_ENV=production` for production accounts and HTTPS for a deployed site.

Beside **Sign up**, open **API Login** and enter a Deriv Personal Access Token with **Trade**
permission. Select the Options account you want to connect. Running a strategy on a
**Real money** account can place trades using its real funds. Keep me signed in
remembers the selected account and encrypted token in this browser's IndexedDB.
Turn it off on shared devices. The key is available to this site's scripts, so
anyone with access to the browser profile can use a remembered account. Signing
out clears the saved login. Clearing site data or revoking the token requires
another login. On a different device use Deriv's **Log in** with the same verified
account or enter the token again. Credentials are never synced by email.
Open the header balance to switch between active Demo and Real Options accounts
available to your login. Stop trading and wait for outstanding orders first.
On Demo, **Reset demo balance** asks Deriv to restore its default virtual balance.
The reset requires permission from Deriv and is unavailable for real accounts.

### Rotate markets after a trade

In Bot Builder, open **Configure…** in the **Market rotation** block directly
below **Trade type**. Select at least two exact markets in trading order, save,
and set the block's dropdown to **On**. The bot
starts on the first selected market. After each settled contract, it moves to
the next market if the strategy reaches **Trade again**, then wraps to the first
market. The current market's entry conditions must be met before it buys.

The dropdown is saved in the strategy XML. The selected markets are saved in the
browser. Older XML files get the block with rotation set to **Off**.
The bot checks the selected markets for the strategy's contract types before
starting. A rotation run stops on an order error. An unconfirmed purchase blocks
further orders in the current page session, so check Deriv trade history before
restarting that session.

### Fast execution

Enable **Fast execution** next to **Run** before starting the bot. While the
bot is ready to buy, it evaluates incoming ticks in arrival order, including
ticks that share a timestamp. Each evaluation uses the tick history captured
when that tick arrived. The entry conditions still control whether the bot buys.
Only one purchase can be pending or open at a time.

If 128 entry ticks are waiting and another arrives, the bot stops and reports
that it could not keep up. Deriv still controls tick delivery, quote availability,
order acceptance, settlement, and request limits.

### AI trading

Open **AI** next to **Bot Builder** and connect a Deriv account. Set the base
stake, take profit, stop loss, and optional martingale multiplier, then press
**Start**. The scanner ranks fresh Volatility markets by recent relative
price movement. It checks the quieter half using two historical windows
and the current contract price. It can
wait without trading when no candidate qualifies. The win-rate calculation is
a historical filter and has no guarantee of predicting the next contract.

The bot opens one contract at a time. After a loss, it can consider Over 4,
Under 5, Even, Odd, Rise, and Fall. A win resets the stake and returns the
scanner to Rise/Fall. Recovery is capped at three attempts, and the bot checks
that the next stake fits the remaining session loss budget. **Stop** prevents
new orders while an existing purchase or contract is being resolved. Leaving
the AI tab also stops the session.

### Digit Entry

Open **Digit Entry** next to **AI**. Choose Even, Odd, Over 4, or Under 5 and
select an entry digit. Use the market checkboxes to choose one or more regular
or one-second Volatility indices. All markets are selected initially. The session
subscribes to your selection and submits a one-tick contract on each eligible fresh
signal, including while earlier purchases await confirmation when Fast execution
is On (the default). Deriv determines the execution tick.
The entry digit triggers an order only when the previous tick on the same
market fits the contract. Even requires an even digit, Odd an odd digit,
Over 4 a digit from 5 to 9, and Under 5 a digit from 0 to 4. Over 4 and Under 5
keep their contract barriers at 4 and 5.

Set your stake, take profit, stop loss, martingale multiplier, and the
consecutive loss count at which the stake first increases. A win resets the
loss streak. The bot checks the next stake against the remaining loss budget,
tracks ticks during open contracts, and never queues a past signal for later execution.
Switching tabs inside the app keeps the session running. **Stop** ends entries.
The full calculated stake must fit the remaining stop-loss budget after reserving
all unresolved purchases. It is never silently reduced to the remaining balance.
If pending contracts might free that budget, new orders wait for them to settle.
Otherwise the session stops when its next stake cannot fit the loss budget, when
the calculated amount exceeds supported currency precision, or at take profit.
It pauses for disconnections, request limits and confirmed rejections, then
resumes on fresh ticks. Closing or reloading
the browser page ends the in-memory session.

**Trade history** shows the market, outcome, stake, P/L, trigger digit, next
observed digit, and Deriv's settlement digit. A next-tick match requires both
the timestamp and price to agree. **Clear history** empties the list, and
refreshing the browser always starts with an empty history. Clearing the list
does not change session P/L or interrupt an active order.
**Entry signals** counts every matching tick received, the orders sent, and
matches blocked by an active order, connection, cooldown, or risk limit.
Blocked matches are never replayed after the original tick.

**Fast execution** defaults to On. An explicit Off selection waits for the prior
order to resolve. With On, the next continuous live tick estimates the result for
immediate martingale sizing until Deriv settles the order. Estimates are provisional:
network or broker timing can place settlement on a different tick. Late official
results correct future sizing in purchase order, never in reply-arrival order;
they cannot retroactively change already sent orders. Digit Entry sends orders on
one market at a time, including in Fast execution. Other selected markets can
qualify again after all outstanding orders on the active market resolve.
Outstanding stakes count
against the stop-loss budget, and request limits still apply.
Fast execution keeps scanning after a confirmation timeout while the unresolved
stake remains reserved. A shared settlement subscription avoids one additional
subscription request per trade. Pending/open orders, reserved stake and the active
market are visible alongside the entry counters. Duplicate or out-of-order quotes
never trigger extra orders. A feed gap, invalid timestamp or precision change
clears previous-digit signals and pending live predictions. If that leaves a trade
result unknown, its next martingale step waits for the official outcome instead
of guessing. Only fresh qualifying ticks can submit new orders.

### Consecutive

Open **Consecutive → Live scanner** to preview public Deriv ticks without signing in.
Choose **Markets**, check the indices to follow and apply the selection.
The scanner keeps up to ten recent digits per market with the newest on the right.
Expand a row to inspect the current Even, Odd, Over 4 and Under 5 streaks.
The progress bars count toward your selected signal. A check mark shows the
qualifying contract, which may be the opposite of the streak in Reverse.
The preview cannot submit orders. A gap in the expected tick sequence clears
that market's progress. The connection and first quote have separate startup
timeouts. If a live market goes quiet for eight seconds, the scanner retries
that subscription individually and waits for fresh ticks. Other markets
keep their digits and progress. A full feed outage reconnects automatically.

Open **Settings** on smaller screens or use **Trade settings** on desktop.
Connect a Deriv account and review the account type, stake and risk limits
before selecting **Start bot**. Real accounts use real money. Trading starts
with fresh ticks and the scanner switches to the trading session's own feed.
**Start bot** arms the session immediately and waits for fresh qualifying ticks.
**Stop bot** immediately disables new orders and shows the bot as stopped. It
cannot cancel a purchase already sent to Deriv. Outstanding trades keep their
reservations and continue reconciling in the background, including replies that
arrive after a timeout. Start stays disabled while these trades are unresolved
so a new session cannot reuse their money or receive their late results.
**Trades** shows the order history, signal counts and reasons for blocked
matches. The scanner needs no additional environment variables.

**Confirmed P/L** contains official settled results. **Live estimate** also
includes pending losses inferred from a continuous next tick and pending wins
whose actual payout has been returned by Deriv. A winning digit without a known
payout is not assigned a guessed profit. The page counts orders still awaiting
an outcome or payout and shows **Worst-case P/L** after subtracting all reserved
stakes from confirmed profit. Currency-unit arithmetic avoids accumulating
floating-point rounding differences at the configured limits.

Risk checks run before a tick can submit another order. A live loss estimate at
the stop-loss limit stops new entries; a fully priced live estimate at take
profit does the same without waiting for official settlement. A live stop is
protective and remains stopped if a later correction changes the result. The
broker determines the actual entry/exit ticks and final payout, so estimates
can differ from final profit. Open contracts can still change P/L after Stop.
Unconfirmed exposure always remains included in the loss budget.

Choose Even, Odd, Over 4, Under 5, or either Both option and select one or more Volatility markets. Each market has
its own streak. Choose how many consecutive digits to wait for (1–10, default 3).
**All four** evaluates both digit groups independently. If both groups
qualify on the same tick, the bot can submit two orders on the active market.
Both contracts share a martingale loss counter. Two estimated losses can
increase the next stake twice, subject to the remaining stop-loss budget.
Choose **Continue** to watch the matching digit group or **Reverse** to
watch the opposite group. For example, Even with Reverse watches odd digits
and submits an Even order.
With **Continue**, the bot submits immediately when the streak reaches
the threshold. Every further matching live tick triggers another one-tick
order on the same market, even if a previous purchase or settlement is
still pending. For Odd with a threshold of 3, digits `1, 3, 5, 7, 9, 2`
trigger orders after `5`, `7` and `9`. The `2` breaks the streak. The bot
continues scanning and waits for three new odd digits before entering again.
In All four, each group follows its own streak.

Both directions keep scanning after a confirmation timeout while the
unconfirmed stake remains reserved. Only one market trades at a time.
Continue keeps the first market through the streak even if a win settles
before the next tick. Outstanding orders keep that market reserved until resolved.
New stakes use the next observed digit as an estimate for pending orders.
Deriv's actual settlement replaces the estimate for future stakes. All
outstanding stakes count against the stop-loss budget. A confirmed win resets
the confirmed loss streak. Reverse also resets its signal on a win.
Deriv determines the execution tick. If a confirmed loss contradicts
a Continue estimate, only that same run can be reset. A newer streak is
unaffected. Connection gaps, request limits and risk controls can prevent
orders. Blocked signals are counted in the session.

### Hedging

Open **Hedging**, choose a contract pair and a market, and set the stake per
leg, take profit, stop loss, and
martingale multiplier. A multiplier of `1` keeps the stake fixed.

Choose three-tick Only Ups (`RUNHIGH`) paired with two-tick Only Downs
(`RUNLOW`), or two-tick Rise (`CALL`) paired with two-tick Fall (`PUT`).
Only Ups / Only Downs lists active Volatility markets, including 1s markets.
Rise / Fall lists active Step Index markets.
Select a Step Index to see live two-tick Rise and Fall results from comparable
historical samples. The analysis panel is informational and paired orders use
the bot's existing Start and Stop controls.
The bot sends both purchases back-to-back and waits for both legs to settle before
starting another pair. Either win resets the stake to the base amount, even
when the combined P/L is negative. Two losses increase the next stake.

Deriv processes the purchases separately. Trade history shows whether the
reported entry prices and timestamps matched. A fully settled pair
can be followed by another pair even if the reported ticks differ. An incomplete
pair stops new orders. If a purchase or settlement remains unconfirmed, check
Deriv trade history before restarting. Stopping prevents future purchases
while open contracts settle at expiry.

## Step 4: Build for Production

```bash
npm run build
```

This produces a static build in the `dist/` directory (Rsbuild output — there is no
`.next`/`out`). Serve the contents of `dist/` from any web server or static host.
SmartCharts engine assets are copied into `dist/js/smartcharts/` during the build.

### Deploy to Netlify

Import this repository into Netlify. The included `netlify.toml` selects Node
24, runs `npm run build`, publishes `dist`, and serves the app for direct route
visits.

The public OAuth and API Login application IDs are configured in
`netlify.toml` as `NEXT_PUBLIC_DERIV_APP_ID` and `NEXT_PUBLIC_DERIV_PAT_APP_ID`.
The Netlify configuration defaults to production Deriv endpoints and root-relative
assets. Leave the base directory at the repository root. Local environment files
are intentionally excluded from Git and do not transfer to Netlify.
Register the deployed HTTPS callback URL in your Deriv OAuth application
before using OAuth. Rebuild after editing build-time variables. Keep personal
access tokens out of Git and out of build-time variables.

## Google Drive integration (optional)

Saving/loading strategies to Google Drive stays disabled unless `GD_CLIENT_ID`,
`GD_APP_ID`, and `GD_API_KEY` are all set. **If it's not set up in your host
environment yet:**

1. **Get the credentials** — follow Google's [Picker set-up guide](https://developers.google.com/workspace/drive/picker/guides/web-picker#set-up-environment):
   enable the **Google Picker API** + **Drive API**, then create an **OAuth 2.0
   Client ID** (Web application) and an **API key**. Use the project number as `GD_APP_ID`.
2. **Authorize your domain** — add your deployed URL (e.g. `https://your-app.vercel.app`)
   to the OAuth client's **Authorized JavaScript origins** (exact origin; no wildcards).
3. **Set them in your host env — not in source** — add the three vars to your host
   (Vercel → Settings → Environment Variables; Heroku → Settings → Config Vars).
   Don't commit them to the repo.
4. **Rebuild** — they're baked in at build time (`source.define`), so trigger a new build/deploy.

> Deploying via Deriv App Builder? Open your app in **Edit** mode and enter these
> three values — App Builder injects them into your host environment for you
> (never into the app source).

## Branding & White-labeling

Branding (logo, primary color, fonts, app name) is driven by **`brand.config.json`**,
not Next.js config:

- **Colors / fonts / app name** — edit `brand.config.json`, then run
  `npm run generate:brand-css` to bake the values into the theme CSS variables. This
  runs automatically on `npm install`, `npm run dev`, and `npm run build`.
- **Logo** — drop a `public/logo.<png|jpg|jpeg|webp>` to set the header logo; it is also
  used as the favicon. Without it, a letter badge (the app name's first letter) is shown.
- **Theme** — a light/dark toggle lives in the header; the chart re-themes with it.

When assembled by the App Builder, these are configured for you (logo upload, color,
font, and app name are injected at deploy time).

## Demo purchase execution

For strategies that buy from a proposal, the bot can request fresh quotes while
the current demo purchase is awaiting confirmation. This applies when market
rotation and automatic error recovery are off. The next buy still waits for
Deriv to confirm settlement of the current contract.

## Alternating markets

Open **Alternating** beside Consecutive and select at least two volatility indices. The scanner follows every selected market in parallel. Only the current market can submit a fresh signal. Rotation starts at the top of the scanner and wraps after the last row.

Choose every trade, one loss, or a consecutive loss count. A win or break-even clears the rotation loss count. Contracts triggered together on one tick count as one entry using combined settled profit. Rejected orders do not count. Waiting for settlement can skip signals. Martingale and session limits carry across markets. Try the strategy on Demo first.

**Consecutive digits** defaults to On. Off buys on the first eligible live tick and again after each settlement without using digit values for entry. Combined contract choices cycle one contract per entry in the order listed. Risk limits and order throttling still apply.

**Market order** defaults to ascending volatility (standard before 1s at the same level). Random draws a starting market and draws again only when a switch is due, excluding the current market. With two selected markets the next choice is fixed. Random selection does not predict Deriv outcomes.

**Fast execution** is off by default in Alternating. On allows overlapping purchases on eligible ticks. Every-trade rotation advances on dispatch, even if rejected later. Loss-based rotation continues on the same market until confirmed results in entry order trigger a switch. Late results from earlier turns still affect account profit and sizing. Provisional digit outcomes may differ from the actual settlement. Unresolved stakes consume risk budget and Stop prevents new orders without cancelling submitted ones.

Fast Martingale uses the next live digit from each order's own market as a provisional result. If a missing digit could change the rounded stake, the bot skips that signal until sizing is known and requires a fresh eligible tick. Fixed stakes and stakes below the increase threshold may overlap. Same-tick contracts share the pre-entry stake, then each contract contributes to the progression in submission order. Confirmed results replace estimates for future orders only.

## Loading and caching

Direct visits to Consecutive and Alternating defer Blockly initialization until leaving the scanner tabs. After initialization the editor stays mounted. The active tab bundle loads during startup and the remaining tabs load on navigation intent. The public instrument list is reused in memory for up to 60 seconds. Quotes, balances and orders are never served from that cache. Netlify caches fingerprinted production JS and CSS under /static/ for one year. Keep filenames content-hashed in those directories.

## Forex Robot

Open #forex next to Bot Builder. This page uses the configured Deriv public WebSocket for gold and major currency pairs. No extra keys are needed. It requests up to 150 candles, refreshes open markets every 15 seconds and pauses background requests when hidden. Closed, delayed or disconnected markets do not display actionable levels.

Completed candles drive EMA 20/50 trend, simple 14-period RSI and mean true range. Conditional breakout levels use 20-bar extremes, a 1.5 ATR stop and 2:1 target before costs. These rules have no validated win rate.

Forex Robot automatically compares 1m, 5m, 15m, 30m, 1h, 4h and daily data. The 5m setup requires five agreeing EMA trends, no opposing 1h/4h/daily trend, matching price structure, two separate breakout-zone tests, and confirming tick activity. Tick volume counts Deriv price updates, not transactions. Pressure and zones infer potential interest from price movement and do not identify market participants. Historical activity is timestamped when closed. No forecast accuracy has been established.

The Forex Robot chart uses [TradingView Lightweight Charts™](https://www.tradingview.com/) (Copyright © 2025 TradingView, Inc., Apache 2.0) with Deriv candles. Interval buttons change only the view. The robot still checks all seven periods. EMA lines include the forming candle, while analysis uses completed candles. S/R toggles support and resistance. Expand opens a larger chart and Escape restores it.

The Forex Robot overview automatically scans all 11 supported instruments across seven timeframes through one public socket. Up to six data requests run concurrently. Selecting an instrument changes the chart without restarting the watchlist. Closed markets show historical readings only. Hidden tabs suspend scanning and reconnect on return.

### Optional Forex Robot execution

Automatic trading starts off. Connect a Deriv account with trading permission and select Start trading on the Forex Robot page. Real-money sessions require confirmation. While visible, the page watches all eleven instruments for live quotes crossing qualified five-minute breakout levels. It requests a 100× MULTUP or MULTDOWN proposal only where supported. Broker-side stop loss and take profit are amounts in the account currency, not the indicative price levels. The session cap limits the number of orders, not profit or loss. Multiple contracts may overlap. Entry slippage and losses up to the stake are possible.

Each instrument can submit once per signal candle in this browser. Use one trading tab and device. Stop, navigation, hiding the page or a disconnect stops new purchases, not orders already sent. Review contract IDs and open positions in Deriv. An uncertain purchase stops new submissions and must be checked there before restarting. No automatic retry of a submitted buy.

### Forex Robot history and profit limits

Select a pair and run Backtest on 24, 72, 144 or 288 completed five-minute candles. The replay checks seven timeframes and historical quote pressure at the first breakout per candle. Signals can overlap. Results use ideal trigger fills, +2R targets and -1R stops. Later bars touching both levels count as losses. Open signals are excluded from net R and win rate. This simulation excludes broker costs, multiplier execution and account limits.

Daily, weekly and monthly targets use account currency. Blank or zero disables a target. Starting saves the targets in this browser per account and currency. Only Forex Robot purchases recorded here are tracked. Clearing site data removes that history. Settled net profit is checked every five seconds while connected. Periods reset at midnight UTC, Monday UTC and the first of each month UTC. Any reached target stops new submissions. Pending orders and open contracts can change final profit. Restart manually after a stop. No extra environment variables are required.

### Rise and Fall

Open #rise_fall and select a Volatility index and direction. The chart uses Deriv SmartCharts with one-minute candles. A separate Deriv OHLC subscription powers entries. If that stream drops, entries pause and reconnect automatically with a delay capped at 15 seconds. Missed entries are never replayed. Rise requires a completed green candle and Fall requires a completed red one. Alternating starts with Rise after green or Fall after red. A loss reverses the previous contract direction and a win keeps it. A refund keeps direction and stake. Subsequent candle colours do not override the result. The opening tick triggers a settlement check. When an opening is missed, the pending direction and stake carry forward to the next eligible minute. Trade history records the actual contract. Flat candles cannot seed a direction. Stale or missing openings are skipped. Keep the device clock synchronized and the page visible.

Only a live tick timestamped at the minute boundary can request a quote expiring at the next UTC minute. Only a matching stake and expiry can proceed within the first two seconds. Broker entry ticks and exit prices can differ from chart boundaries. There are no mid-minute retries. Alternating uses fast execution. While a contract runs, the bot reads its entry spot and payout. At expiry it compares the new minute's first tick with that entry. A provisional win keeps direction and resets the stake. A provisional loss reverses direction and applies Martingale. This can submit a new purchase before settlement. The previous stake is reserved against the stop loss. An equal price, missing entry or risk-limit uncertainty requires confirmation and may skip the opening. If settlement disagrees, new orders stop. A submitted order cannot be undone. Net profit and history use confirmed results only.

Stake and session limits are in account currency. The multiplier applies to the stake of the losing trade. A win resets it. Set 1 for fixed stakes. The session ends at either net limit or before a stake could breach the loss limit. Stop prevents further submissions. Check Deriv for outstanding contracts after disconnects. Session profit resets on restart. Confirmed Rise and Fall trades are stored per account and currency in this browser. Clear trades removes completed rows across all pages for the current account and currency after confirmation. Open contracts, session totals and broker records are unaffected. Clearing browser data removes this history. No additional environment variables are required.

#### Rise and Fall transactions

Full report filters the recorded account history by market, UTC candle date and contract ID across every page. Open trades contribute to total and highest stakes. Net profit, payout, return on settled stake and peak-to-trough drawdown use confirmed results. Win rate excludes break-even trades. Streaks follow chronological order within the filtered records. Level 0 means base stake, and each Martingale increase adds one level. Older records without levels are excluded from the level maximum. Clear trades affects only the filtered, completed trades selected at confirmation and leaves session risk limits unchanged.

### Alternating stop and risk controls

Stop disables entries immediately. Already submitted orders continue settling and Start remains disabled until they resolve. The stop-loss budget includes unresolved stakes. Standard rotation uses settled results. Fast rotation checks live digit estimates and rechecks once payout and settlement data arrive. Unknown payouts are not included as profit. Final results can differ from estimates.

### Startup and market availability

Navigation loads independently of the Deriv market list. Scanner tabs load their own feeds. Bot Builder waits for market data and offers Retry if startup stalls. Chart assets initialize when a chart is loaded. Reconnecting does not authorize trading on its own. No additional environment variables are needed.
