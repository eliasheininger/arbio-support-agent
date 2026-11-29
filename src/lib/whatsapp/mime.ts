/** File types by name, because Vonage sends a file's name but not its type. */

const TYPES: Readonly<Record<string, string>> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  heic: "image/heic",
  heif: "image/heif",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/opus",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  amr: "audio/amr",
  pdf: "application/pdf",
};

/** "https://…/photo.JPG?x=1" -> "image/jpeg" */
export function mimeTypeOf(name: string): string | undefined {
  const extension = /\.([a-z0-9]+)$/i.exec(name.split(/[?#]/)[0])?.[1].toLowerCase();
  return extension === undefined ? undefined : TYPES[extension];
}

/** "audio/wav; codecs=1" -> "wav". The first extension listed above wins. */
export function extensionOf(mimeType: string): string | undefined {
  const base = mimeType.split(";")[0].trim().toLowerCase();
  return Object.keys(TYPES).find((extension) => TYPES[extension] === base);
}
