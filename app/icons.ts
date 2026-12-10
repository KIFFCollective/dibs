/**
 * The app's icon: a flag planted on a server (a claim on a shared resource), drawn for light and
 * dark dashboards. Kept as SVG text so it is easy to edit; the host needs base64 data URIs, at
 * most 32 KiB in total.
 */

function claimedServer(stroke: string, fill: string): string {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">',
    `<g stroke="${stroke}" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round">`,
    `<rect x="6" y="36" width="52" height="23" rx="6" fill="${fill}"/>`,
    '<path d="M19 36V6" fill="none"/>',
    `<path d="M19 6h31l-8 9.5 8 9.5H19Z" fill="${stroke}"/>`,
    '<path d="M33 47.5h13" fill="none"/>',
    "</g>",
    `<circle cx="19" cy="47.5" r="3.5" fill="${stroke}"/>`,
    "</svg>",
  ].join("");
}

function dataUri(svg: string): string {
  return `data:image/svg+xml;base64,${btoa(svg)}`;
}

export const ICON_LIGHT = claimedServer("#1f2328", "#ffffff");
export const ICON_DARK = claimedServer("#e6edf3", "#0d1117");

export const icons = [
  { src: dataUri(ICON_LIGHT), mimeType: "image/svg+xml", theme: "light" as const },
  { src: dataUri(ICON_DARK), mimeType: "image/svg+xml", theme: "dark" as const },
];
