// Carpetas temporales de las pruebas: se borran solas cuando termina el proceso.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const raiz = os.tmpdir(), hechas = [];
process.on('exit', () => { for (const c of hechas) try { fs.rmSync(c, { recursive: true, force: true, maxRetries: 3 }); } catch { /* quedó algo abierto */ } });
module.exports = () => { const c = fs.mkdtempSync(path.join(raiz, 'esee-prueba-')); hechas.push(c); return c; };
