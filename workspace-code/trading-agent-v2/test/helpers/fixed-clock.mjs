// Loaded with --import, it starts a CLI process's clock at TEST_NOW (epoch ms), so commands that
// use Date.now() can be tested at a set time of day.
const Real = Date;
const shift = Number(process.env.TEST_NOW) - Real.now();
globalThis.Date = class extends Real {
  constructor(...args) {
    if (args.length) super(...args);
    else super(Real.now() + shift);
  }
  static now() { return Real.now() + shift; }
};
