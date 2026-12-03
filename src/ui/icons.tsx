const paths: Record<string, string> = {
  play: 'M7 5v14l11-7z',
  sound: 'M3 9h4l5-4v14l-5-4H3zm13.5 3a4.5 4.5 0 00-2.5-4v8a4.5 4.5 0 002.5-4zM14 3.2v2.1a7 7 0 010 13.4v2.1a9 9 0 000-17.6z',
  mute: 'M3 9h4l5-4v14l-5-4H3zm13.6.3L18 7.9l2 2 2-2 1.4 1.4-2 2 2 2-1.4 1.4-2-2-2 2-1.4-1.4 2-2z',
  pause: 'M7 5h4v14H7zM13 5h4v14h-4z',
  plus: 'M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z',
  trash: 'M9 3h6l1 2h4v2H4V5h4zM6 9h12l-1 12H7z',
  eye: 'M12 5c5 0 9 4.5 10 7-1 2.5-5 7-10 7S3 14.5 2 12c1-2.5 5-7 10-7zm0 3a4 4 0 100 8 4 4 0 000-8z',
  eyeOff: 'M3 4.3L4.3 3 21 19.7 19.7 21l-3.2-3.2A10.6 10.6 0 0112 19c-5 0-9-4.5-10-7 .6-1.4 2-3.4 4-5zM12 5c5 0 9 4.5 10 7-.5 1.2-1.6 2.8-3.1 4.2L15.8 13a4 4 0 00-4.8-4.8L8.8 6A9.9 9.9 0 0112 5z',
  up: 'M12 6l6 6h-4v6h-4v-6H6z',
  down: 'M12 18l-6-6h4V6h4v6h4z',
  camera: 'M4 7h3l2-2h6l2 2h3v12H4zm8 3a3.5 3.5 0 100 7 3.5 3.5 0 000-7z',
  upload: 'M12 3l5 5h-3v6h-4V8H7zM5 17h14v3H5z',
  download: 'M10 3h4v7h3l-5 5-5-5h3zM5 17h14v3H5z',
  undo: 'M8 7V3L2 9l6 6v-4h7a4 4 0 010 8h-3v2h3a6 6 0 000-12z',
  redo: 'M16 7V3l6 6-6 6v-4H9a4 4 0 000 8h3v2H9A6 6 0 019 7z',
  windows: 'M3 5h12v9H3zm2 2v5h8V7zm12-2h4v14H7v-3h2v1h10V7h-2z',
  help: 'M12 2a10 10 0 110 20 10 10 0 010-20zm-1 14v2h2v-2zm1-10a4 4 0 00-4 4h2a2 2 0 114 0c0 2-3 1.8-3 5h2c0-2.2 3-2.5 3-5a4 4 0 00-4-4z',
  film: 'M4 4h16v16H4zm2 2v2h2V6zm10 0v2h2V6zM6 10v4h12v-4zm0 6v2h2v-2zm10 0v2h2v-2z',
  cube: 'M12 2l9 5v10l-9 5-9-5V7zm0 2.3L5.5 8 12 11.6 18.5 8zM5 9.7v6.1l6 3.3v-6.1zm14 0l-6 3.3v6.1l6-3.3z',
  x: 'M6.4 5L12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4z',
  diamond: 'M12 3l9 9-9 9-9-9z',
  focus: 'M4 4h6v2H6v4H4zm10 0h6v6h-2V6h-4zM4 14h2v4h4v2H4zm14 0h2v6h-6v-2h4zM12 9a3 3 0 110 6 3 3 0 010-6z',
  layers: 'M12 2l10 5-10 5L2 7zm-7.5 8.7L12 14.5l7.5-3.8L22 12l-10 5-10-5zm0 5L12 19.5l7.5-3.8L22 17l-10 5-10-5z',
  copy: 'M8 3h11v13h-2V5H8zM4 7h11v14H4z',
  loop: 'M7 7h10v3l4-4-4-4v3H5v6h2zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2z',
  cursor: 'M5 3l14 8-6 1.5L16 20l-3 1.3-3-7.5L5 18z',
  wand: 'M3 19L15 7l2 2L5 21zM17 2l1 2 2 1-2 1-1 2-1-2-2-1 2-1zM20 9l.7 1.3L22 11l-1.3.7L20 13l-.7-1.3L18 11l1.3-.7z',
  image: 'M3 5h18v14H3zm2 2v8l4-4 3 3 4-5 3 4V7zm3 1a2 2 0 110 4 2 2 0 010-4z',
  share: 'M9 11a4 4 0 100-8 4 4 0 000 8zm7.5 0a3 3 0 100-6 3 3 0 000 6zM1.5 20c0-3.6 3.4-6 7.5-6s7.5 2.4 7.5 6zm16.5 0c0-2.2-.8-4-2.2-5.3l.7-.1c3.3 0 6 2.1 6 5.4z',
  history: 'M13 3a9 9 0 11-8.5 12h2.1A7 7 0 1013 5a7 7 0 00-5.3 2.4L10 10H3V3l2.3 2.3A9 9 0 0113 3zm-1 4h2v5.2l3.6 2.1-1 1.7L12 13.4z',
  plug: 'M8 2h2v5h4V2h2v5h2v4a6 6 0 01-5 5.9V22h-2v-5.1A6 6 0 016 11V7h2z',
};

export function Icon({ name, size = 16 }: { name: keyof typeof paths | string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
      <path d={paths[name] ?? ''} />
    </svg>
  );
}
