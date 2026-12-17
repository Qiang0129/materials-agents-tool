/**
 * Crisp 1.75px Lucide-style inline SVG icon registry for Shadow DOM & Options UI.
 * Closed static map — zero user/untrusted HTML interpolation.
 */
import { BRAND_LOGO_DATA_URI } from "./brand-logo-data.js";

export type IconName =
  | "brand"
  | "panel-right"
  | "pip"
  | "sun"
  | "moon"
  | "sliders"
  | "square-pen"
  | "x"
  | "plus"
  | "cpu"
  | "sparkles"
  | "chevron-down"
  | "chevron-right"
  | "check"
  | "arrow-up"
  | "square-stop"
  | "upload-cloud"
  | "database"
  | "layout-template"
  | "file-archive"
  | "file-text"
  | "check-circle"
  | "alert-triangle"
  | "x-circle"
  | "git-branch"
  | "eye"
  | "eye-off"
  | "refresh"
  | "trash"
  | "shield-check"
  | "arrow-right"
  | "arrow-left"
  | "layers"
  | "info"
  | "history"
  | "search"
  | "pencil"
  | "message-square"
  | "pause"
  | "play"
  | "activity"
  | "external-link"
  | "folder-open"
  | "download"
  | "save"
  | "paperclip"
  | "wand"
  | "compass"
  | "rotate-cw"
  | "copy"
  | "lock";

const ICON_PATHS: Record<IconName, string> = {
  brand:
    '<path d="M12 2.5L20 7v10l-8 4.5L4 17V7l8-4.5z" stroke-width="1.8"/><path d="M12 22V12M20 7l-8 5-8-5" stroke-width="1.65"/><circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/>',
  "panel-right":
    '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M15 4v16"/>',
  pip:
    '<rect x="3" y="4" width="18" height="16" rx="2.5"/><rect x="11" y="11" width="7" height="6" rx="1.2"/>',
  sun:
    '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
  moon:
    '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
  sliders:
    '<line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/><circle cx="9" cy="6" r="2" fill="var(--bg-canvas, #fff)"/><circle cx="15" cy="12" r="2" fill="var(--bg-canvas, #fff)"/><circle cx="11" cy="18" r="2" fill="var(--bg-canvas, #fff)"/>',
  "square-pen":
    '<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.375 2.625a2.121 2.121 0 1 1 3 3L12 15l-4 1 1-4Z"/>',
  x:
    '<path d="M18 6 6 18M6 6l12 12"/>',
  plus:
    '<path d="M12 5v14M5 12h14"/>',
  cpu:
    '<rect x="5" y="5" width="14" height="14" rx="2.5"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/>',
  sparkles:
    '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/>',
  "chevron-down":
    '<path d="m6 9 6 6 6-6"/>',
  "chevron-right":
    '<path d="m9 18 6-6-6-6"/>',
  check:
    '<path d="M20 6 9 17l-5-5"/>',
  "arrow-up":
    '<path d="m5 12 7-7 7 7M12 19V5"/>',
  "square-stop":
    '<rect x="6" y="6" width="12" height="12" rx="2.2" fill="currentColor" stroke="none"/>',
  "upload-cloud":
    '<path d="M4 14.9A7 7 0 1 1 15.7 8h1.8a4.5 4.5 0 0 1 2.5 8.24"/><path d="M12 12v9"/><path d="m16 16-4-4-4 4"/>',
  database:
    '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/>',
  "layout-template":
    '<rect x="3" y="3" width="18" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  "file-archive":
    '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 12h.01M10 15h.01M10 18h.01"/>',
  "file-text":
    '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M8 13h8M8 17h6"/>',
  "check-circle":
    '<circle cx="12" cy="12" r="9"/><path d="m9 12 2 2 4-4"/>',
  "alert-triangle":
    '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4M12 17h.01"/>',
  "x-circle":
    '<circle cx="12" cy="12" r="9"/><path d="m15 9-6 6M9 9l6 6"/>',
  "git-branch":
    '<line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
  eye:
    '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  "eye-off":
    '<path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c6.5 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3.5 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/>',
  refresh:
    '<path d="M3 12a9 9 0 0 1 15.36-6.36L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15.36 6.36L3 16"/><path d="M8 16H3v5"/>',
  trash:
    '<path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/>',
  "shield-check":
    '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/>',
  "arrow-right":
    '<path d="M5 12h14M13 5l7 7-7 7"/>',
  "arrow-left":
    '<path d="M19 12H5M12 19l-7-7 7-7"/>',
  layers:
    '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
  info:
    '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
  history:
    '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>',
  search:
    '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  pencil:
    '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>',
  "message-square":
    '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  pause:
    '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>',
  play:
    '<polygon points="6 4 20 12 6 20 6 4"/>',
  activity:
    '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
  "external-link":
    '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  "folder-open":
    '<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/>',
  download:
    '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
  save:
    '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/>',
  paperclip:
    '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
  wand:
    '<path d="m15 4-1 1 4 4 1-1a2.83 2.83 0 1 0-4-4Z"/><path d="m13 6-9 9a2 2 0 0 0 0 2.83l1.17 1.17a2 2 0 0 0 2.83 0l9-9"/><path d="M5 3v4M3 5h4M19 15v4M17 17h4"/>',
  compass:
    '<circle cx="12" cy="12" r="9"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/>',
  "rotate-cw":
    '<path d="M20.5 12.5a8.5 8.5 0 1 1-2.49-6.01L20.5 9"/><path d="M20.5 4v5h-5"/>',
  copy:
    '<rect width="11" height="13.5" x="8.5" y="3.5" rx="2.3"/><path d="M6 7.5h-.5a2 2 0 0 0-2 2v8.7a2.3 2.3 0 0 0 2.3 2.3h6.9a2 2 0 0 0 2-2V18"/>',
  lock:
    '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>'
};

/**
 * Full-color transparent brand emblem derived from icons/logo.png.
 * Embedded as a compact 128x128 RGBA data URI so Shadow DOM, Options page,
 * and http:// host pages render identically without web_accessible_resources.
 */
export function brandLogoMarkup(size = 28, className = "svg-ico brand-svg"): string {
  return (
    `<img class="${className}" src="${BRAND_LOGO_DATA_URI}" width="${size}" height="${size}" ` +
    `alt="" aria-hidden="true" draggable="false" style="width:${size}px;height:${size}px;object-fit:contain;display:block;flex-shrink:0;" />`
  );
}

export function createBrandLogo(size = 28, className = "svg-ico brand-svg"): HTMLImageElement {
  const img = document.createElement("img");
  img.className = className;
  img.src = BRAND_LOGO_DATA_URI;
  img.width = size;
  img.height = size;
  img.alt = "";
  img.setAttribute("aria-hidden", "true");
  img.draggable = false;
  img.style.width = `${size}px`;
  img.style.height = `${size}px`;
  img.style.objectFit = "contain";
  img.style.display = "block";
  img.style.flexShrink = "0";
  return img;
}

export function svgMarkup(name: IconName, size = 16, className = "svg-ico"): string {
  const inner = ICON_PATHS[name];
  return `<svg class="${className}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
}

export function createIcon(name: IconName, size = 16, className = "svg-ico"): SVGSVGElement {
  const tpl = document.createElement("template");
  tpl.innerHTML = svgMarkup(name, size, className);
  return tpl.content.firstElementChild as SVGSVGElement;
}
