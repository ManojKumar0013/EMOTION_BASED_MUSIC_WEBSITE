import { starterTracks } from './core.js';

export const publicAssets = ['index.html','login.html','signup.html','account.js','manage.html','manage.js',
  'api.js','app.js','core.js','catalog.js','style.css','account-panel.css','player-card.css',
  ...new Set(starterTracks.flatMap(song => [song.audio,song.image]))];
