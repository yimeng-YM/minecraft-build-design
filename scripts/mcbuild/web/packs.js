// Read only matching files, in memory. Never evaluate JavaScript or desktop GLSL from a pack.
import { unzipSync } from 'three/examples/jsm/libs/fflate.module.js';

const MB = 1024 * 1024;
const normalize = path => path.replace(/\\/g, '/').toLowerCase();
const blockPath = path => normalize(path).match(/(?:^|\/)assets\/([a-z0-9_.-]+)\/textures\/blocks?\/(.+)\.png$/);
const tileKey = path => {
  const match = blockPath(path);
  return match ? match[1] + ':block/' + match[2] : null;
};

async function entries(file, accept, limit) {
  if (file.size > 256*MB) throw Error('size');
  let total = 0, count = 0;
  return Object.entries(unzipSync(new Uint8Array(await file.arrayBuffer()), {
    filter({name, originalSize, size}) {
      if (++count > 60000) throw Error('size');
      if (!accept(name)) return false;
      total += Math.max(size, originalSize);
      if (total > limit || originalSize > 16*MB) throw Error('size');
      return true;
    },
  }));
}

async function texturePack(file, scene, base, maxTextureSize) {
  const ids = new Map(scene.tileNames.map((name, index) => [name, index]));
  const files = await entries(file, path => ids.has(tileKey(path)) && tileKey(path) !== null, 96*MB);
  const tiles = new Map();
  const [width, height] = scene.atlasSize;
  const cols = width/16, rows = height/16;
  const cap = Math.min(256, Math.floor(Math.min(maxTextureSize, 4096)/Math.max(cols, rows)));
  let side = 16;
  for (const [path, bytes] of files) {
    if (bytes.length < 24) continue;
    const head = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const w = head.getUint32(16), h = head.getUint32(20);
    if (head.getUint32(0) !== 0x89504e47 || !w || !h || w*h > 16777216 || w > 4096 || h > 32768) continue;
    side = Math.max(side, Math.min(cap, w));
    tiles.set(ids.get(tileKey(path)), bytes);
  }
  const canvas = document.createElement('canvas');
  canvas.width = cols*side; canvas.height = rows*side;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(base, 0, 0, canvas.width, canvas.height);
  let count = 0;
  for (const [id, bytes] of tiles) {
    const bitmap = await createImageBitmap(new Blob([bytes], {type:'image/png'})).catch(() => null);
    if (!bitmap) continue;
    const x = (id%cols)*side, y = Math.floor(id/cols)*side;
    ctx.clearRect(x, y, side, side);
    ctx.drawImage(bitmap, 0, 0, bitmap.width, Math.min(bitmap.width, bitmap.height), x, y, side, side);
    bitmap.close();
    ++count;
  }
  if (!count) throw Error('noTiles');
  return {canvas, count};
}

// Only literal constants are portable between shader pipelines. No preprocessor or includes.
const fields = {
  sunpathrotation: ['rotation', -180, 180],
  shadowmapresolution: ['resolution', 256, 4096],
  shadowdistance: ['distance', 8, 1024],
  exposuremultiplier: ['exposure', .25, 3],
  saturation: ['saturation', 0, 2],
};
async function shaderPack(file) {
  const sources = await entries(file, path =>
    /(?:^|\/)shaders\/.*\.(?:glsl|fsh|vsh|properties|inc)$/i.test(normalize(path)), 24*MB);
  sources.sort(([a], [b]) => Number(/settings|options/i.test(b)) - Number(/settings|options/i.test(a)));
  const decoder = new TextDecoder(), options = {};
  for (const [, bytes] of sources) {
    const source = decoder.decode(bytes).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    const literals = /^[ \t]*(?:const[ \t]+(?:float|int)[ \t]+|#[ \t]*define[ \t]+)?(\w+)(?:[ \t]*=[ \t]*|[ \t]+)\(?([-+]?\d*\.?\d+)[fF]?\)?[ \t]*;?[ \t]*\r?$/gm;
    for (const [, name, literal] of source.matchAll(literals)) {
      const key = name.toLowerCase().replaceAll('_', '');
      if (!Object.prototype.hasOwnProperty.call(fields, key)) continue;
      const [field, min, max] = fields[key];
      // Bliss-style SATURATION is a delta around zero.
      let value = Number(literal) + (field === 'saturation' ? 1 : 0);
      if (field === 'resolution') value = Math.round(value);
      options[field] ??= Math.max(min, Math.min(max, value));
    }
  }
  if (!Object.keys(options).length) throw Error('noShader');
  return options;
}

export function packControls(scene, page, base, maxSize, setTexture, setSun) {
  const $ = id => document.getElementById(id);
  if (!$('lighting')) return; // video stage
  const ui = page.ui;
  const custom = $('customLight'), lighting = $('lighting');
  let imported;
  lighting.onchange = () => {
    setSun(lighting.value === 'custom' ? imported : lighting.value === 'sun' ? {} : null);
    $('shaderInfo').hidden = lighting.value !== 'custom';
  };
  lighting.value = page.lighting === 'sun' ? 'sun' : 'base';
  lighting.onchange();
  function picker(name, apply) {
    const input = $(name+'File'), button = $(name+'Load'), error = $(name+'Error');
    button.onclick = () => input.click();
    input.onchange = async () => {
      const file = input.files[0];
      if (!file) return;
      input.value = '';
      error.textContent = ui.reading;
      button.disabled = true;
      try {
        await apply(file);
        error.textContent = '';
      } catch (e) {
        error.textContent = ['size','noTiles','noShader'].includes(e.message) ? ui[e.message] : ui.badPack;
      } finally { button.disabled = false; }
    };
  }
  picker('shader', async file => {
    const settings = await shaderPack(file);
    imported = settings;
    custom.textContent = file.name;
    custom.hidden = false; lighting.value = 'custom'; lighting.onchange();
    $('shaderInfo').textContent = ui.approx + ' · ' + Object.entries(settings).map(([k,v]) =>
      ui[k] + ' ' + Number(v.toFixed(3)) + (k === 'rotation' ? '°' : '')).join(' · ');
  });
  if (scene.plain || !scene.tileNames) {
    $('textureLoad').disabled = true; $('textureInfo').textContent = ui.needJar;
    return;
  }
  picker('texture', async file => {
    const result = await texturePack(file, scene, base, maxSize);
    setTexture(result.canvas);
    $('textureInfo').textContent = file.name + ' · ' + result.count + ' ' + ui.replaced;
    $('textureReset').disabled = false;
  });
  $('textureReset').onclick = () => {
    setTexture(base);
    $('textureInfo').textContent = $('textureError').textContent = '';
    $('textureReset').disabled = true;
  };
}
