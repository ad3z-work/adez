import CandleTrader from '../rise-fall/candle-trader';

const metals = [{ symbol: 'frxXAUUSD', name: 'XAUUSD · Gold' }, { symbol: 'frxXAGUSD', name: 'XAGUSD · Silver' }];
const currencies = ['EURUSD', 'GBPUSD', 'USDJPY', 'AUDUSD', 'USDCAD', 'USDCHF', 'EURJPY', 'EURGBP', 'NZDUSD']
    .map(name => ({ symbol: 'frx' + name, name }));

export default function Forex5m({ visible, onRunning }: { visible: boolean; onRunning: (running: boolean) => void }) {
    return <CandleTrader title='Forex 5m' interval={300} visible={visible} onRunning={onRunning}
        metals={metals} currencies={currencies} />;
}
