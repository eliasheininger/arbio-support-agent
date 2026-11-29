/**
 * heic-convert ships no types. Only the one call this app makes is declared.
 */
declare module "heic-convert" {
  interface Options {
    /** The HEIC or HEIF file. */
    buffer: Uint8Array | ArrayBufferLike;
    format: "JPEG" | "PNG";
    /** JPEG only, 0 to 1. */
    quality?: number;
  }
  function convert(options: Options): Promise<ArrayBuffer>;
  export default convert;
}
