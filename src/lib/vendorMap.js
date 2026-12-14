'use strict';
/** First-party hosting of front-end libraries (no third-party script CDNs → strict CSP, no supply-chain surprises). */
const path = require('path');
const config = require('../config');

const nm = (...p) => path.join(config.root, 'node_modules', ...p);

module.exports = {
  bootstrap: nm('bootstrap', 'dist'),
  icons: nm('bootstrap-icons', 'font'),
  flatpickr: nm('flatpickr', 'dist'),
  leaflet: nm('leaflet', 'dist'),
  font: nm('@fontsource', 'plus-jakarta-sans'),
};
