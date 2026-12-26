const paths = {
    scanner:
        'M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m8 0h3a2 2 0 0 0 2-2v-3M3 12h5l2-5 4 10 2-5h5',
    settings:
        'M3 6h4m4 0h10M3 12h10m4 0h4M3 18h5m4 0h9M11 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm6 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm-5 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
    markets: 'm3 7 9-5 9 5-9 5-9-5Zm0 5 9 5 9-5M3 17l9 5 9-5',
    history: 'M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v5l3 2',
    activity: 'M2 12h5l3-9 4 18 3-9h5',
    close: 'm6 6 12 12M18 6 6 18',
    chevron: 'm6 9 6 6 6-6',
    arrow: 'M4 12h16m-6-6 6 6-6 6',
    play: 'M6 4a1 1 0 0 1 1.5-.86l13 8a1 1 0 0 1 0 1.72l-13 8A1 1 0 0 1 6 20Z',
    stop: 'M5 5h14v14H5z',
    wallet: 'M20 8H5a2 2 0 0 1 0-4h13v4M3 6v12a2 2 0 0 0 2 2h15V8m0 4h-5v4h5',
    shield: 'M12 2 4 5v6c0 5 4 9 8 11 4-2 8-6 8-11V5L12 2Zm-3 10 2 2 4-5',
    info: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 11v5m0-9v.2',
    check: 'm4 12 5 5L20 6',
};

export function Icon({ name, size = 18 }: { name: keyof typeof paths; size?: number }) {
    return (
        <svg
            aria-hidden='true'
            width={size}
            height={size}
            viewBox='0 0 24 24'
            fill='none'
            stroke='currentColor'
            strokeWidth='1.8'
            strokeLinecap='round'
            strokeLinejoin='round'
        >
            <path d={paths[name]} fill={name === 'play' || name === 'stop' ? 'currentColor' : 'none'} />
        </svg>
    );
}
