import { useEffect, useState } from 'react';
import { localize } from '@deriv-com/translations';
import { analyseStepTicks, trackStepTicks } from '@/services/hedging-tick-analysis';

export default function StepTickPanel({ symbol }: { symbol: string }) {
    const [analysis, setAnalysis] = useState<ReturnType<typeof analyseStepTicks>>();
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        try {
            return trackStepTicks(symbol, ticks => setAnalysis(analyseStepTicks(ticks)), () => setFailed(true));
        } catch {
            setFailed(true);
        }
    }, [symbol, attempt]);

    return (
        <section aria-label={localize('Live Step Index analysis')}>
            <h2>{localize('Live tick analysis')}</h2>
            {failed ? <p role='alert'>
                {localize('Live ticks are unavailable.')}
                {' '}
                <button type='button' onClick={() => {
                    setAnalysis(undefined);
                    setFailed(false);
                    setAttempt(value => value + 1);
                }}>{localize('Retry')}</button>
            </p> : analysis?.latest ? <>
                <dl className='ai-trading__metrics'>
                    <div><dt>{localize('Latest price')}</dt><dd>{analysis.latest.quote}</dd></div>
                    <div><dt>{localize('Comparable samples')}</dt><dd>{analysis.samples}</dd></div>
                    <div><dt>{localize('Rise wins')}</dt><dd>{analysis.rise}</dd></div>
                    <div><dt>{localize('Fall wins')}</dt><dd>{analysis.fall}</dd></div>
                </dl>
                <p role='status'>{analysis.bias
                    ? localize('Historical signal: {{direction}}', { direction: localize(analysis.bias) })
                    : localize('Gathering comparable ticks.')}</p>
                <p>{localize('Samples use the same preceding move direction and a two-tick outcome. This signal is informational.')}</p>
            </> : <p role='status'>{localize('Loading live ticks…')}</p>}
        </section>
    );
}
