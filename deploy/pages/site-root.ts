// Where the snapshot is published, handed from the exporter to the snapshot's own scripts through one
// meta element. static.js is served as a plain script and keeps its own copy of the selector; the
// pages-publish test checks that the two agree.
export const SITE_ROOT_META = "snapshot-site-root";
export const SITE_ROOT_SELECTOR = `meta[name="${SITE_ROOT_META}"]`;
