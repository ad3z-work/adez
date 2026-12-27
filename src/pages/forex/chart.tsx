import { useEffect, useRef, useState } from 'react';
import { CandlestickSeries, ColorType, createChart, CrosshairMode, LineSeries, LineStyle,
    type IChartApi, type IPriceLine, type ISeriesApi, type UTCTimestamp } from 'lightweight-charts';
import { labels, periods, type Frames, type review } from './analysis';

type Analysis = ReturnType<typeof review>;
type Props = {
    index: number;
    choose: (index: number) => void;
    frames: Frames;
    pip: number;
    instrument: string;
    status: string;
    analysis: Analysis;
    plan: { entry: number; stop: number; target: number } | null;
};

const stamp = (epoch: number) => epoch as UTCTimestamp;
const date = (epoch: number) => new Date(epoch * 1000).toISOString().slice(0, 16).replace('T', ' ');

export default function Chart({ index, choose, frames, pip, instrument, status, analysis, plan }: Props) {
    const [averages, showAverages] = useState(true);
    const [levels, showLevels] = useState(true);
    const [expanded, expand] = useState(false);
    const [hover, setHover] = useState<number>();
    const container = useRef<HTMLDivElement>(null);
    const chart = useRef<IChartApi | null>(null);
    const plot = useRef<ISeriesApi<'Candlestick'> | null>(null);
    const lines = useRef<ISeriesApi<'Line'>[]>([]);
    const bars = frames[periods[index]];
    const last = bars[bars.length - 1];
    const selected = bars.find(bar => bar.epoch === hover) ?? last;
    const precision = Math.max(0, Math.round(-Math.log10(pip)));
    const price = (n: number) => n.toFixed(precision);
    const change = selected.close - selected.open;
    const result = analysis.rows[index].result;

    useEffect(() => {
        const api = createChart(container.current!, {
            autoSize: true,
            layout: { background: { type: ColorType.Solid, color: '#131722' }, textColor: '#b2b9c9', fontSize: 11 },
            grid: { vertLines: { color: '#202634' }, horzLines: { color: '#232a38' } },
            crosshair: { mode: CrosshairMode.Normal },
            rightPriceScale: { borderColor: '#313747', scaleMargins: { top: 0.1, bottom: 0.1 } },
            timeScale: { timeVisible: index !== 6, secondsVisible: false, rightOffset: 5,
                barSpacing: 9, borderColor: '#313747', minBarSpacing: 3 },
            handleScroll: { vertTouchDrag: false },
        });
        chart.current = api;
        const priceFormat = { type: 'price' as const, precision, minMove: pip };
        plot.current = api.addSeries(CandlestickSeries, {
            priceFormat, upColor: '#26a69a', downColor: '#ef5350', borderVisible: false,
            wickUpColor: '#26a69a', wickDownColor: '#ef5350', priceLineStyle: LineStyle.Dotted,
        });
        lines.current = ['#f5b83b', '#729cff'].map(color => api.addSeries(LineSeries, {
            color, priceFormat, lineWidth: 2, priceLineVisible: false, lastValueVisible: false,
            crosshairMarkerVisible: false,
        }));
        api.subscribeCrosshairMove(param => setHover(typeof param.time === 'number' ? param.time : undefined));
        setHover(undefined);
        return () => {
            api.remove();
            chart.current = null;
            plot.current = null;
            lines.current = [];
        };
    }, [index, pip, precision]);

    useEffect(() => {
        plot.current.setData(bars.map(bar => ({ ...bar, time: stamp(bar.epoch) })));
        lines.current.forEach((line, i) => {
            const period = i ? 50 : 20;
            let value = 0;
            const points = bars.flatMap((bar, j) => {
                if (j < period) value += bar.close / period;
                else value += (bar.close - value) * 2 / (period + 1);
                return j < period - 1 ? [] : [{ time: stamp(bar.epoch), value }];
            });
            line.setData(points);
        });
    }, [bars, index, pip]);

    useEffect(() => {
        lines.current.forEach(line => line.applyOptions({ visible: averages }));
    }, [averages, index, pip]);

    useEffect(() => {
        const series = plot.current;
        const marks: IPriceLine[] = [];
        const mark = (title: string, price: number, color: string) => {
            marks.push(series.createPriceLine({ price, color, title, lineWidth: 1, lineStyle: LineStyle.Dashed }));
        };
        if (levels && result) {
            mark('R', result.resistance, '#ff8791');
            mark('S', result.support, '#41c9b3');
        }
        if (index === 1 && plan) {
            mark('Entry', plan.entry, '#88aaff');
            mark('SL', plan.stop, '#ff5252');
            mark('TP', plan.target, '#36c786');
        }
        return () => {
            if (plot.current === series) marks.forEach(line => series.removePriceLine(line));
        };
    }, [index, pip, levels, result, plan]);

    useEffect(() => {
        if (!expanded) return;
        const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') expand(false); };
        window.addEventListener('keydown', escape);
        return () => window.removeEventListener('keydown', escape);
    }, [expanded]);

    function reset() {
        chart.current.priceScale('right').applyOptions({ autoScale: true });
        chart.current.timeScale().resetTimeScale();
        chart.current.timeScale().scrollToRealTime();
    }

    return <article className={'fx-chart' + (expanded ? ' fx-wide' : '')}>
        <div className='fx-tools' aria-label='Chart interval'>
            {labels.map((label, i) => <button key={label} aria-pressed={i === index}
                onClick={() => choose(i)}>{label}</button>)}
            <button className='fx-expand' onClick={() => expand(!expanded)}>{expanded ? 'Restore' : 'Expand'}</button>
        </div>
        <div className='fx-legend'>
            <div className='fx-row'><strong>{instrument} · {labels[index]}</strong><span role='status'>{status}</span></div>
            <div className='fx-values' data-up={change >= 0}>
                <span>O {price(selected.open)}</span><span>H {price(selected.high)}</span>
                <span>L {price(selected.low)}</span><span>C {price(selected.close)}</span>
                <span>{change >= 0 ? '+' : ''}{(change / selected.open * 100).toFixed(2)}%</span>
            </div>
            <small>{date(selected.epoch)} UTC</small>
        </div>
        <div className='fx-canvas' ref={container} role='img' aria-label={instrument + ' interactive candlestick chart'} />
        <div className='fx-tools'>
            <button aria-pressed={averages} onClick={() => showAverages(!averages)}>EMA <b>20</b> / <em>50</em></button>
            <button aria-pressed={levels} onClick={() => showLevels(!levels)}>S / R</button>
            <button onClick={reset}>Reset view</button>
            <a href='https://www.tradingview.com/' target='_blank' rel='noreferrer'>TradingView Lightweight Charts™</a>
        </div>
    </article>;
}
