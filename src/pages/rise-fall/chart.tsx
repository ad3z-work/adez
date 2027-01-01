import '../chart/public-path';
import { Component, type ReactNode, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { useSmartChartAdaptor } from '@/hooks/useSmartChartAdaptor';
import { useStore } from '@/hooks/useStore';
import { SmartChart } from '@deriv-com/smartcharts-champion';
import { useDevice } from '@deriv-com/ui';
import '@deriv-com/smartcharts-champion/dist/smartcharts.css';

class ChartBoundary extends Component<{ children: ReactNode; refresh: () => void }> {
    state = { failed: false };
    static getDerivedStateFromError() { return { failed: true }; }
    render() {
        return this.state.failed ? <button onClick={this.props.refresh}>Reload Deriv chart</button> : this.props.children;
    }
}

const DerivChart = observer(({ symbol, refresh, interval, chartId }: { chartId: string; symbol: string; interval: 60 | 300; refresh: () => void }) => {
    const { chartData, getQuotes, subscribeQuotes, unsubscribeQuotes, error, isLoading } = useSmartChartAdaptor();
    const { common, ui, chart_store } = useStore();
    const { isMobile } = useDevice();
    if (error || (!isLoading && !chartData.activeSymbols.length))
        return <div role='alert'>
            <p>{error?.message || 'Deriv market data is unavailable.'}</p>
            <button type='button' onClick={refresh}>Retry Deriv chart</button>
        </div>;
    if (!chartData.activeSymbols.length) return <p role='status'>Loading Deriv chart…</p>;
    const settings = {
        countdown: true, language: common.current_language.toLowerCase(),
        position: 'bottom', theme: ui.is_dark_mode_on ? 'dark' : 'light',
    };
    return <SmartChart id={chartId} symbol={symbol} chartType='candles' granularity={interval}
        getQuotes={getQuotes} subscribeQuotes={subscribeQuotes} unsubscribeQuotes={unsubscribeQuotes}
        chartData={chartData} getMarketsOrder={chart_store.getMarketsOrder}
        settings={settings} leftMargin={isMobile ? 32 : 80}
        topWidgets={() => null} chartControlsWidgets={null} enabledChartFooter={false} enabledNavigationWidget={!isMobile}
        isMobile={isMobile} isConnectionOpened isLive />;
});

export default function MinuteChart({ symbol, interval = 60, chartId = 'rise-fall' }: { chartId?: string; symbol: string; interval?: 60 | 300 }) {
    const [version, change] = useState(0);
    const refresh = () => change(v => v + 1);
    return <div dir='ltr' className='rf-chart' style={{ position: 'relative', height: 'clamp(280px, 42vh, 460px)', marginBlock: '1.2rem' }}>
        <ChartBoundary key={version} refresh={refresh}>
            <DerivChart chartId={chartId} interval={interval} symbol={symbol} refresh={refresh} />
        </ChartBoundary>
    </div>;
}
