// Encabezados de video tal como los manda una cámara de verdad.
'use strict';
const hex = (s) => Buffer.from('00000001' + s, 'hex');
module.exports = {
  // La misma imagen (1920×1080): la cámara fue subiendo el caudal que declara, 512 → 768 → 921 kbps
  CAUDALES: [
    '27640032ad00ce80780227e5c05a80810178000003000800000300f1b401f402eefffe05',
    '27640032ad00ce80780227e5c05a80810178000003000800000300f1ab805dc008cafffe05',
    '27640032ad00ce80780227e5c05a80810178000003000800000300f188000706c00015147bfff814',
  ].map(hex),
  CHICA: hex('2764001ead00ce80c839a6a020405e0000030002000003003c64807d00bbbfff8140'),   // 800×448
  PPS: hex('28ee3cb0'),
};
