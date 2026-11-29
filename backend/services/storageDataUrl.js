function decodeStorageDataUrl(data) {
  // FileReader keeps MIME parameters such as audio/webm;codecs=opus.
  const match = /^data:[^,\r\n]*;base64,([A-Za-z0-9+/\s]+={0,2})$/i.exec(data.trim());
  if (!match) throw new Error('Invalid base64 media data');
  const bytes = Buffer.from(match[1], 'base64');
  if (!bytes.length) throw new Error('The audio or media file is empty');
  return bytes;
}

module.exports = { decodeStorageDataUrl };
