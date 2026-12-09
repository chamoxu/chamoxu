import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

let sharp = null;
try {
  sharp = (await import('sharp')).default;
  sharp.cache(false);
} catch {
  sharp = null;
}

const TYPES = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
  'video/mp4': 'mp4', 'video/webm': 'webm',
};

/** Détecte le vrai type par signature (on ne se fie jamais au Content-Type / à l'extension envoyés). */
export async function sniffMime(file) {
  const fh = await fsp.open(file, 'r');
  try {
    const b = Buffer.alloc(16);
    await fh.read(b, 0, 16, 0);
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
    if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
    if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
    if (b.subarray(0, 4).toString('latin1') === 'GIF8') return 'image/gif';
    if (b.subarray(4, 8).toString('latin1') === 'ftyp') return 'video/mp4';
    if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'video/webm';
    return null;
  } finally {
    await fh.close();
  }
}

export function createStorage({ cfg }) {
  const privateDir = path.join(cfg.dataDir, 'private');
  const previewDir = path.join(cfg.dataDir, 'previews');
  const tmpDir = path.join(cfg.dataDir, 'tmp');
  for (const d of [privateDir, previewDir, tmpDir]) fs.mkdirSync(d, { recursive: true });

  const rid = () => crypto.randomBytes(18).toString('hex');
  const safeJoin = (dir, name) => {
    const p = path.join(dir, path.basename(name));
    return p;
  };

  const watermark = (w, h) =>
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
         <style>text{font:700 ${Math.max(18, Math.round(w / 9))}px sans-serif;fill:#fff;fill-opacity:.55;letter-spacing:4px}</style>
         <text x="50%" y="50%" text-anchor="middle" dominant-baseline="middle" transform="rotate(-25 ${w / 2} ${h / 2})">APERÇU</text>
       </svg>`,
    );

  return {
    tmpDir,
    hasImageProcessing: !!sharp,

    /**
     * Valide + range le fichier source. Pour les images, ré-encode sans métadonnées (EXIF/GPS)
     * et génère un aperçu flouté + filigrané. Renvoie les infos à stocker en base.
     */
    async ingestSource(tmpPath, originalName) {
      const mime = await sniffMime(tmpPath);
      if (!mime) throw Object.assign(new Error('Type de fichier non supporté (JPEG, PNG, WebP, GIF, MP4, WebM).'), { status: 415 });
      const ext = TYPES[mime];
      const name = `${rid()}.${ext}`;
      const dest = path.join(privateDir, name);
      let previewName = null;

      const isStill = mime.startsWith('image/') && mime !== 'image/gif';
      if (sharp && isStill) {
        const base = sharp(tmpPath, { limitInputPixels: 120e6 }).rotate(); // applique l'orientation puis supprime l'EXIF
        const out = mime === 'image/jpeg' ? base.clone().jpeg({ quality: 95, mozjpeg: true })
          : mime === 'image/png' ? base.clone().png({ compressionLevel: 9 })
          : base.clone().webp({ quality: 95 });
        await out.toFile(dest);
        await fsp.rm(tmpPath, { force: true });
        previewName = await this.makePreview(dest);
      } else {
        await fsp.rename(tmpPath, dest).catch(async () => {
          await fsp.copyFile(tmpPath, dest);
          await fsp.rm(tmpPath, { force: true });
        });
        if (sharp && mime === 'image/gif') previewName = await this.makePreview(dest).catch(() => null);
      }
      const st = await fsp.stat(dest);
      return {
        source_path: name, source_mime: mime, source_size: st.size,
        source_name: path.basename(String(originalName || name)).slice(0, 200),
        preview_path: previewName,
      };
    },

    async makePreview(srcPath) {
      if (!sharp) return null;
      const img = sharp(srcPath, { limitInputPixels: 120e6, pages: 1 }).rotate();
      const resized = await img.resize({ width: 720, height: 720, fit: 'inside', withoutEnlargement: true }).blur(14).toBuffer({ resolveWithObject: true });
      const { width, height } = resized.info;
      const name = `${rid()}.jpg`;
      await sharp(resized.data)
        .composite([{ input: watermark(width, height) }])
        .jpeg({ quality: 70 })
        .toFile(path.join(previewDir, name));
      return name;
    },

    /** Aperçu fourni par l'admin : réduit + sans métadonnées. Pas de floutage (c'est l'admin qui choisit). */
    async ingestCustomPreview(tmpPath) {
      const mime = await sniffMime(tmpPath);
      if (!mime || !mime.startsWith('image/')) throw Object.assign(new Error('Aperçu : image requise.'), { status: 415 });
      if (!sharp) throw Object.assign(new Error('Traitement d’image indisponible.'), { status: 501 });
      const name = `${rid()}.jpg`;
      await sharp(tmpPath, { limitInputPixels: 120e6, pages: 1 }).rotate()
        .resize({ width: 1000, height: 1000, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 78 }).toFile(path.join(previewDir, name));
      await fsp.rm(tmpPath, { force: true });
      return name;
    },

    sourceFile: (name) => safeJoin(privateDir, name),
    previewFile: (name) => safeJoin(previewDir, name),
    async removeSource(name) { if (name) await fsp.rm(safeJoin(privateDir, name), { force: true }); },
    async removePreview(name) { if (name) await fsp.rm(safeJoin(previewDir, name), { force: true }); },
    async cleanTmp() {
      for (const f of await fsp.readdir(tmpDir)) await fsp.rm(path.join(tmpDir, f), { force: true });
    },
  };
}
