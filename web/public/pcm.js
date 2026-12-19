class Capture extends AudioWorkletProcessor {
  process([input]) {
    if (input[0])
      this.port.postMessage({ frame: currentFrame, data: input[0] });
    return true;
  }
}
registerProcessor("capture", Capture);
class Safety extends AudioWorkletProcessor {
  peak = 0;
  counter = 0;
  prev = [];
  gain = 1;
  process([input], [output]) {
    for (let i = 0; i < output[0].length; i++) {
      let p = 0;
      for (let j = 0; j < output.length; j++) {
        const x = input[j]?.[i] ?? 0,
          h = (this.prev[j] ??= [0, 0, 0]),
          [a, b, c] = h;
        p = Math.max(p, Math.abs(x));
        for (let k = 1; k < 4; k++) {
          const t = k / 4;
          p = Math.max(
            p,
            Math.abs(
              b +
                0.5 *
                  t *
                  (c -
                    a +
                    t *
                      (2 * a - 5 * b + 4 * c - x + t * (3 * (b - c) + x - a))),
            ),
          );
        }
        h[0] = b;
        h[1] = c;
        h[2] = x;
      }
      this.peak = Math.max(this.peak, p);
      this.gain = Math.min(1, this.gain + 0.0001, 0.89125 / Math.max(p, 1e-9));
      for (let j = 0; j < output.length; j++)
        output[j][i] = (input[j]?.[i] ?? 0) * this.gain;
    }
    if (++this.counter === 16) {
      this.port.postMessage(this.peak);
      this.counter = this.peak = 0;
    }
    return true;
  }
}
registerProcessor("safety", Safety);
