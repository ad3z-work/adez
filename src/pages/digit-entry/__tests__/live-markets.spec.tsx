import { render, screen } from '@testing-library/react';
import LiveMarkets from '../live-markets';

test('shows only market names and digits and keeps the last digit visible when the feed reconnects', () => {
    const market = { symbol: 'R_10', name: 'Volatility 10 Index', ticks: 42, digit: 0 };
    const { rerender } = render(<LiveMarkets markets={[{ ...market, updated: Date.now() }]} />);

    expect(screen.getAllByRole('columnheader').map(header => header.textContent)).toEqual(['Market', 'Last digit']);
    expect(screen.getByRole('rowheader', { name: market.name })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '0' })).toBeInTheDocument();
    expect(screen.queryByText('42')).not.toBeInTheDocument();

    rerender(<LiveMarkets markets={[market]} />);
    expect(screen.getByRole('cell', { name: '0. Live updates are unavailable.' })).toHaveTextContent('0');
});
