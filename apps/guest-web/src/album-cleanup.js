export function releaseAlbumObjectUrls(root, revoke = url => URL.revokeObjectURL(url)) {
  const images = root.querySelectorAll('img.album-photo[src^="blob:"]');
  for (const image of images) {
    if (typeof image.src === "string" && image.src.startsWith("blob:")) revoke(image.src);
    image.removeAttribute("src");
  }
}
