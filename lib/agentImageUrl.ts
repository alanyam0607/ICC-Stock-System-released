// Accept direct, public ImgBB image links only. Never return the viewer or deletion link.
export function validImgBBUrl(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 2048 &&
    /^https:\/\/i\.ibb\.co(?:\.com)?\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9._%~-]+\.(?:jpe?g|png|webp)$/i.test(value) &&
    !/%(?:00|0[ad]|2f|5c)/i.test(value)
  );
}
