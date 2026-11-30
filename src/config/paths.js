'use strict';
// Backend paths. Product photos/videos live in the UI repo (public/media); the seed script only needs to read them
// if you want real files attached — point MEDIA_DIR at that folder (optional).
const path = require('path');
module.exports = {
  media: process.env.MEDIA_DIR ? path.resolve(process.env.MEDIA_DIR) : '',
  data: path.join(__dirname, '..', '..', 'data'),
};
