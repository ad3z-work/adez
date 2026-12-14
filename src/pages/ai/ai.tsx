import { useEffect, useRef, useState, type FormEvent } from 'react';
import { observer } from 'mobx-react-lite';
import { localize } from '@deriv-com/translations';
import Button from '@/components/shared_ui/button';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import { AiTradingSession, initialAiState, type AiState } from '@/services/ai-trading.service';
import './ai.scss';

const fieldDefinitions = [
    { name: 'stake', label: 'Base stake', value: '1' },
    { name: 'target', label: 'Take profit', value: '5' },
    { name: 'loss', label: 'Stop loss', value: '5' },
    { name: 'multiplier', label: 'Martingale multiplier', value: '1' },
] as const;

const AiPage = observer(() => {
    const { run_panel } = useStore();
    const { authData, isAuthorized } = useApiBase();
    const [state, setState] = useState<AiState>(initialAiState);
    const [error, setError] = useState('');
    const session = useRef<AiTradingSession>(null);
    const currency = authData?.currency;
    const blocked = run_panel.is_running || run_panel.has_open_contract;

    useEffect(() => {
        let mounted = true;
        const current = new AiTradingSession(update => { if (mounted) setState(update); });
        session.current = current;
        return () => {
            mounted = false;
            current.stop('AI tab closed.');
            session.current = null;
        };
    }, []);

    function start(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setError('');
        if (blocked || !isAuthorized || !authData?.loginid || !currency) return;
        const values = new FormData(event.currentTarget);
        try {
            session.current?.start({
                stake: Number(values.get('stake')),
                target: Number(values.get('target')),
                loss: Number(values.get('loss')),
                multiplier: Number(values.get('multiplier')),
            }, authData.loginid, currency);
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : localize('Could not start AI trading.'));
        }
    }

    return (
        <section className='ai-trading' aria-labelledby='ai-trading-title'>
            <header className='ai-trading__header'>
                <h1 id='ai-trading-title'>{localize('AI trading')}</h1>
                <p>{localize('Rule-based analysis scans live Deriv Volatility markets and waits for a signal that clears the quoted break-even rate.')}</p>
                <p>
                    {isAuthorized && authData
                        ? localize('{{mode}} account · {{id}}', {
                              mode: authData.is_virtual ? localize('Demo') : localize('Real money'),
                              id: authData.loginid,
                          })
                        : localize('Log in to a Deriv trading account to start.')}
                    {blocked && !state.running ? ` ${localize('Stop Bot Builder before starting AI trading.')}` : ''}
                </p>
            </header>
            <div className='ai-trading__grid'>
                <form className='ai-trading__settings' onSubmit={start}>
                    <h2>{localize('Session settings')}</h2>
                    <fieldset disabled={state.running}>
                        {fieldDefinitions.map(field => (
                            <label key={field.name}>
                                {localize(field.label)}{field.name !== 'multiplier' && currency ? ` (${currency})` : ''}
                                <input
                                    name={field.name}
                                    type='number'
                                    required
                                    step='any'
                                    min={field.name === 'multiplier' ? 1 : 0.00000001}
                                    max={field.name === 'multiplier' ? 3 : undefined}
                                    defaultValue={field.value}
                                />
                            </label>
                        ))}
                        <p>{localize('A multiplier of 1 keeps the stake fixed. Recovery stops after three attempts and resets after a win.')}</p>
                    </fieldset>
                    <div className='ai-trading__actions'>
                        <Button type='submit' primary disabled={state.running || !isAuthorized || blocked}>{localize('Start')}</Button>
                        <Button type='button' secondary disabled={!state.running || state.stopping}
                            onClick={() => session.current?.stop()}>{localize('Stop')}</Button>
                    </div>
                    {error && <p role='alert'>{error}</p>}
                </form>
                <div className='ai-trading__results'>
                    <p role='status' aria-live='polite'>{state.status}</p>
                    <dl className='ai-trading__metrics'>
                        <div><dt>{localize('Session P/L')}</dt><dd>{Number(state.profit.toFixed(8))} {currency}</dd></div>
                        <div><dt>{localize('Settled trades')}</dt><dd>{state.trades}</dd></div>
                        <div><dt>{localize('Recovery')}</dt><dd>{state.recovery ? state.recovery : localize('Off')}</dd></div>
                    </dl>
                    <h2>{localize('Live markets')}</h2>
                    {state.markets.length ? (
                        <div className='ai-trading__market-table'>
                            <table>
                                <thead><tr><th>{localize('Market')}</th><th>{localize('Last price')}</th><th>{localize('Ticks')}</th><th>{localize('Feed')}</th></tr></thead>
                                <tbody>
                                    {state.markets.map(market => (
                                        <tr key={market.symbol}><th scope='row'>{market.name}</th><td>{market.quote ?? '—'}</td><td>{market.samples}</td><td>{market.state}</td></tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    ) : <p>{localize('Live ticks appear when scanning starts.')}</p>}
                </div>
            </div>
        </section>
    );
});

export default AiPage;
