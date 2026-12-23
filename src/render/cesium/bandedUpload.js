/**
 * Image uploads in bands of rows. A browser stages each upload's pixels in
 * shared memory the size of that upload and keeps the buffer for the life of
 * the page, in the page and in the GPU process: a sheet sent whole leaves a
 * buffer its size behind in both. Sent a band at a time, it goes through the
 * small staging memory every upload already shares. The texels are the same.
 */
import * as Cesium from 'cesium';
import { rawCubeMap, rawTexture, webglContext } from './internals.js';

/** The most RGBA bytes one band sends. */
export const UPLOAD_BAND_BYTES = 1 << 20;

/** Cube faces by name, as the default renderer names and targets them. */
const CUBE_FACES = [
  ['positiveX', 'TEXTURE_CUBE_MAP_POSITIVE_X'],
  ['negativeX', 'TEXTURE_CUBE_MAP_NEGATIVE_X'],
  ['positiveY', 'TEXTURE_CUBE_MAP_POSITIVE_Y'],
  ['negativeY', 'TEXTURE_CUBE_MAP_NEGATIVE_Y'],
  ['positiveZ', 'TEXTURE_CUBE_MAP_POSITIVE_Z'],
  ['negativeZ', 'TEXTURE_CUBE_MAP_NEGATIVE_Z'],
];

/**
 * Rows in one band of an image `width` pixels wide: at least one.
 * @param {number} width
 * @param {number} [bandBytes]
 * @returns {number}
 */
export function bandRows(width, bandBytes = UPLOAD_BAND_BYTES) {
  return Math.max(1, Math.floor(bandBytes / (width * 4)));
}

/**
 * Write `image` over level 0 of the texture bound at `target` (a 2D target or
 * a cube face), a band of rows at a time, with the pixel-store state the
 * default renderer sets for an image upload to a texture neither flipped nor
 * premultiplied. The rows skipped are reset to none after, as the default
 * renderer's own uploads expect.
 * @param {WebGL2RenderingContext} gl
 * @param {number} target
 * @param {{width: number, height: number}} image An image, canvas or `ImageBitmap` the level's size.
 * @param {number} format
 * @param {number} type
 * @param {number} [bandBytes]
 */
export function writeImageInBands(gl, target, image, format, type, bandBytes) {
  const { width, height } = image;
  const rows = bandRows(width, bandBytes);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(
    gl.UNPACK_COLORSPACE_CONVERSION_WEBGL,
    gl.BROWSER_DEFAULT_WEBGL,
  );
  try {
    for (let y = 0; y < height; y += rows) {
      gl.pixelStorei(gl.UNPACK_SKIP_ROWS, y);
      const h = Math.min(rows, height - y);
      gl.texSubImage2D(target, 0, 0, y, width, h, format, type, image);
    }
  } finally {
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
  }
}

/**
 * A texture holding `image`, the same as
 * `new Cesium.Texture({context, source: image, pixelFormat, sampler, flipY: false})`;
 * on WebGL 2 its pixels go in bands. Nothing may `copyFrom` into it later:
 * the default renderer would take it for blank and clear it first.
 * @param {object} context Cesium Context.
 * @param {{width: number, height: number}} image
 * @param {{pixelFormat?: number, sampler?: object}} [options]
 * @returns {object} Cesium Texture.
 */
export function imageTexture(
  context,
  image,
  { pixelFormat = Cesium.PixelFormat.RGBA, sampler } = {},
) {
  const gl = webglContext({ context });
  if (!context.webgl2 || !gl)
    return new Cesium.Texture({
      context,
      source: image,
      pixelFormat,
      flipY: false,
      sampler,
    });
  const texture = new Cesium.Texture({
    context,
    width: image.width,
    height: image.height,
    pixelFormat,
    pixelDatatype: Cesium.PixelDatatype.UNSIGNED_BYTE,
    flipY: false,
    sampler,
  });
  try {
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, rawTexture(texture));
    writeImageInBands(gl, gl.TEXTURE_2D, image, pixelFormat, gl.UNSIGNED_BYTE);
  } catch (error) {
    texture.destroy();
    throw error;
  } finally {
    gl.bindTexture(gl.TEXTURE_2D, null);
  }
  return texture;
}

/**
 * A cube map holding `faces`, the same as
 * `new Cesium.CubeMap({context, source: faces, flipY: false})`; on WebGL 2,
 * with every face one square size, each face's pixels go in bands. Nothing
 * may `copyFrom` into it later, as for `imageTexture`.
 * @param {object} context Cesium Context.
 * @param {Record<string, {width: number, height: number}>} faces `positiveX` to `negativeZ`.
 * @returns {object} Cesium CubeMap.
 */
export function imageCubeMap(context, faces) {
  const gl = webglContext({ context });
  const size = Number(faces?.positiveX?.width);
  const square =
    size > 0 &&
    CUBE_FACES.every(
      ([name]) =>
        Number(faces[name]?.width) === size &&
        Number(faces[name]?.height) === size,
    );
  // The default renderer's own checks and errors for anything else.
  if (!context.webgl2 || !gl || !square)
    return new Cesium.CubeMap({ context, source: faces, flipY: false });
  const cubeMap = new Cesium.CubeMap({
    context,
    width: size,
    height: size,
    flipY: false,
  });
  try {
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, rawCubeMap(cubeMap));
    for (const [name, target] of CUBE_FACES)
      writeImageInBands(gl, gl[target], faces[name], gl.RGBA, gl.UNSIGNED_BYTE);
  } catch (error) {
    cubeMap.destroy();
    throw error;
  } finally {
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, null);
  }
  return cubeMap;
}
