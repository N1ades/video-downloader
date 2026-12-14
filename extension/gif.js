// GIF89a with one adaptive color table per frame and an infinite loop.
(() => {
  function indexColors(rgba) {
    const count = new Uint32Array(32768);
    const sums = Array.from({ length: 3 }, () => new Uint32Array(32768));
    const keys = [];
    const pixels = new Uint16Array(rgba.length / 4);
    for (let i = 0; i < pixels.length; i++) {
      const offset = i * 4;
      const r = rgba[offset], g = rgba[offset + 1], b = rgba[offset + 2];
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      if (count[key]++ === 0) keys.push(key);
      sums[0][key] += r;
      sums[1][key] += g;
      sums[2][key] += b;
      pixels[i] = key;
    }

    function box(colors) {
      const min = [31, 31, 31], max = [0, 0, 0];
      let weight = 0;
      for (const key of colors) {
        weight += count[key];
        for (let c = 0; c < 3; c++) {
          const value = (key >> (10 - 5 * c)) & 31;
          min[c] = Math.min(min[c], value);
          max[c] = Math.max(max[c], value);
        }
      }
      const range = max.map((value, c) => value - min[c]);
      const span = Math.max(...range);
      return { colors, weight, shift: 10 - 5 * range.indexOf(span), score: span * Math.sqrt(weight) };
    }

    const groups = [box(keys)];
    while (groups.length < 256) {
      let best = 0;
      for (let i = 1; i < groups.length; i++) {
        if (groups[i].score > groups[best].score) best = i;
      }
      const { colors, weight, shift, score } = groups[best];
      if (!score) break;
      colors.sort((a, b) => ((a >> shift) & 31) - ((b >> shift) & 31));
      let split = 0, seen = 0;
      do { seen += count[colors[split++]]; }
      while (seen < weight / 2 && split < colors.length - 1);
      groups[best] = box(colors.slice(0, split));
      groups.push(box(colors.slice(split)));
    }

    const bits = Math.max(1, Math.ceil(Math.log2(groups.length)));
    const palette = new Uint8Array(3 * (1 << bits));
    const lookup = new Uint8Array(32768);
    groups.forEach(({ colors, weight }, index) => {
      const total = [0, 0, 0];
      for (const key of colors) {
        lookup[key] = index;
        for (let c = 0; c < 3; c++) total[c] += sums[c][key];
      }
      for (let c = 0; c < 3; c++) palette[3 * index + c] = Math.round(total[c] / weight);
    });
    return { bits, palette, indices: Uint8Array.from(pixels, key => lookup[key]) };
  }

  function compress(indices, bits) {
    const clear = 1 << bits, end = clear + 1;
    let next = end + 1, codeSize = bits + 1;
    const dict = new Map();
    const bytes = new Uint8Array(Math.ceil(indices.length * 1.6) + 32);
    let buffer = 0, buffered = 0, length = 0;
    function write(code) {
      buffer |= code << buffered;
      buffered += codeSize;
      while (buffered >= 8) {
        bytes[length++] = buffer & 255;
        buffer >>>= 8;
        buffered -= 8;
      }
    }
    write(clear);
    let prefix = indices[0];
    for (let i = 1; i < indices.length; i++) {
      const suffix = indices[i], key = prefix * 256 + suffix;
      const match = dict.get(key);
      if (match !== undefined) {
        prefix = match;
        continue;
      }
      write(prefix);
      if (next === 1 << codeSize && codeSize < 12) codeSize++;
      if (next < 4096) {
        dict.set(key, next++);
      } else {
        write(clear);
        dict.clear();
        codeSize = bits + 1;
        next = end + 1;
      }
      prefix = suffix;
    }
    write(prefix);
    if (next === 1 << codeSize && codeSize < 12) codeSize++;
    write(end);
    if (buffered) bytes[length++] = buffer;

    const packed = new Uint8Array(2 + length + Math.ceil(length / 255));
    packed[0] = bits;
    let offset = 1;
    for (let i = 0; i < length; i += 255) {
      const size = Math.min(255, length - i);
      packed[offset++] = size;
      packed.set(bytes.subarray(i, i + size), offset);
      offset += size;
    }
    return packed;
  }

  globalThis.XGifEncoder = class {
    constructor(width, height) {
      this.width = width;
      this.height = height;
      this.parts = [
        "GIF89a", Uint8Array.of(width, width >> 8, height, height >> 8, 0x70, 0, 0),
        Uint8Array.of(0x21, 0xff, 11), "NETSCAPE2.0", Uint8Array.of(3, 1, 0, 0, 0),
      ];
    }

    addFrame(rgba, delay) {
      const { bits, palette, indices } = indexColors(rgba);
      this.parts.push(
        Uint8Array.of(0x21, 0xf9, 4, 4, delay, delay >> 8, 0, 0),
        Uint8Array.of(0x2c, 0, 0, 0, 0, this.width, this.width >> 8,
          this.height, this.height >> 8, 0x80 | (bits - 1)),
        palette, compress(indices, Math.max(2, bits)),
      );
    }

    finish() {
      return new Blob([...this.parts, Uint8Array.of(0x3b)], { type: "image/gif" });
    }
  };
})();
