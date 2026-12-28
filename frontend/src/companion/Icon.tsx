const shapes = {
  back: 'M20 12H4m7-7-7 7 7 7',
  scan: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5M4 12h16',
  search: 'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0ZM15 15l6 6',
  refresh: 'M21 4v6h-6M3 20v-6h6M4.5 9a8 8 0 0 1 13.3-3L21 10M3 14l3.2 4a8 8 0 0 0 13.3-3',
  restart: 'M3 5v6h6M3 11l3-4a8 8 0 1 1 0 10',
  close: 'm6 6 12 12M18 6 6 18',
  warning: 'M12 3 1.8 21h20.4Z M12 9v5m0 3.2v.2',
  check: 'm4 12 5 5L20 6',
  logs: 'M4 4h16v16H4zM8 9l3 3-3 3m5 0h3',
  down: 'M12 3v16m-7-7 7 7 7-7',
  context: 'M15 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM8 19a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm14 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM12 8v4M5 16v-4h14v4',
  resources: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  settings: 'M4 6h3m4 0h9M4 12h9m4 0h3M4 18h5m4 0h7M11 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0m6 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0m-4 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
  pods: 'm12 2 9 5v10l-9 5-9-5V7l9-5Zm0 20V12M3 7l9 5 9-5',
  copy: 'M9 9h12v12H9zM5 15H3V3h12v2',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 4v3',
}

export function Icon({ name, size = 20 }: { name: keyof typeof shapes; size?: number }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={shapes[name]} /></svg>
}
