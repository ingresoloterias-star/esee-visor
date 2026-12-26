// Lee un MP4 de los que arma el visor: cuántas veces declara el formato (tiene que ser una) y en qué segundo empieza y
// cuánto dura cada cuadro de imagen y cada pedazo de sonido.
'use strict';
module.exports = function leerMp4(b) {
  const r = { formatos: 0, imagen: [], sonido: [] };
  for (let o = 0; o + 8 <= b.length; o += b.readUInt32BE(o)) {
    const tipo = b.toString('latin1', o + 4, o + 8), datos = (caja) => b.indexOf(caja, o, 'latin1') + 4;
    if (tipo === 'moov') r.formatos++;
    if (tipo !== 'moof') continue;
    const esImagen = b.readUInt32BE(datos('tfhd') + 4) === 1, escala = esImagen ? 90000 : 8000;
    r[esImagen ? 'imagen' : 'sonido'].push({ t: Number(b.readBigUInt64BE(datos('tfdt') + 4)) / escala, dura: b.readUInt32BE(datos('trun') + 12) / escala });
  }
  return r;
};
