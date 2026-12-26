import { FIRST_QUOTE_TIMEOUT, MarketTickStreams, STALE_QUOTE_TIMEOUT } from '../market-tick-streams';

function createFeed() {
    const sent: { req_id?: number; ticks?: string; forget?: string }[] = [];
    const feed = new MarketTickStreams({ send: (raw: string) => sent.push(JSON.parse(raw)) } as unknown as WebSocket);
    const advance = (ms: number) => {
        jest.advanceTimersByTime(ms);
        feed.recover(Date.now(), () => undefined);
    };
    feed.subscribe('R_10', true);
    return { feed, sent, advance };
}

beforeEach(() => {
    jest.useFakeTimers();
});

afterEach(() => {
    jest.useRealTimers();
});

test('late original quotes release an orphan subscription and wait for its cancellation before retrying', () => {
    const { feed, sent, advance } = createFeed();
    advance(FIRST_QUOTE_TIMEOUT);
    expect(sent[1]).toMatchObject({ ticks: 'R_10', req_id: 2 });
    expect(feed.resolve({ req_id: 2, error: { code: 'AlreadySubscribed' } })).toBe('R_10');
    feed.failed('R_10');
    const late = { req_id: 1, subscription: { id: 'orphan' }, tick: { symbol: 'R_10' } };
    expect(feed.resolve(late)).toBeUndefined();
    expect(feed.resolve(late)).toBeUndefined();
    expect(sent.slice(2)).toEqual([{ forget: 'orphan', req_id: 3 }]);
    feed.resolve({ req_id: 3, forget: 1 });
    expect(sent[3]).toEqual({ ticks: 'R_10', subscribe: 1, req_id: 4 });
    expect(feed.resolve({ req_id: 4, subscription: { id: 'fresh' } })).toBe('R_10');
});

test('a late orphan does not disturb a healthy replacement or another symbol', () => {
    const { feed, sent, advance } = createFeed();
    advance(FIRST_QUOTE_TIMEOUT);
    feed.resolve({ req_id: 2, subscription: { id: 'fresh' } });
    feed.subscribe('R_25');
    feed.resolve({ req_id: 3, subscription: { id: 'other' } });
    expect(feed.resolve({ req_id: 1, subscription: { id: 'orphan' } })).toBeUndefined();
    expect(sent.slice(3)).toEqual([{ forget: 'orphan' }]);
    expect(feed.resolve({ subscription: { id: 'fresh' } })).toBe('R_10');
    expect(feed.resolve({ subscription: { id: 'other' } })).toBe('R_25');
});

test('an old subscription id without a request id cannot hijack the replacement', () => {
    const { feed, sent, advance } = createFeed();
    feed.resolve({ req_id: 1, subscription: { id: 'old' } });
    feed.received('R_10');
    advance(STALE_QUOTE_TIMEOUT);
    feed.resolve({ req_id: 2, forget: 1 });
    expect(feed.resolve({ tick: { symbol: 'R_10' }, subscription: { id: 'old' } })).toBeUndefined();
    expect(feed.resolve({ req_id: 3, subscription: { id: 'fresh' } })).toBe('R_10');
    expect(sent).toHaveLength(3);
});

test('a cancellation reporting an already absent stream resumes immediately', () => {
    const { feed, sent, advance } = createFeed();
    feed.resolve({ req_id: 1, subscription: { id: 'old' } });
    feed.received('R_10');
    advance(STALE_QUOTE_TIMEOUT);
    feed.resolve({ req_id: 2, forget: 0 });
    expect(sent[2]).toEqual({ ticks: 'R_10', subscribe: 1, req_id: 3 });
});

test('a failed cancellation is retried, and only its matching success starts a new stream', () => {
    const { feed, sent, advance } = createFeed();
    feed.resolve({ req_id: 1, subscription: { id: 'old' } });
    feed.received('R_10');
    advance(STALE_QUOTE_TIMEOUT);
    feed.resolve({ req_id: 2, error: { code: 'ServiceUnavailable' } });
    expect(sent).toHaveLength(2);
    advance(3000);
    expect(sent[2]).toEqual({ forget: 'old', req_id: 3 });
    feed.resolve({ req_id: 2, forget: 1 });
    feed.resolve({ req_id: 3, msg_type: 'tick', tick: { symbol: 'R_10' } });
    expect(sent).toHaveLength(3);
    feed.resolve({ echo_req: { req_id: 3 }, forget: 1 });
    expect(sent[3]).toEqual({ ticks: 'R_10', subscribe: 1, req_id: 4 });
});
