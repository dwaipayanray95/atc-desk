/** Lets any module ask for a redraw without importing the page itself. */
let draw = () => {};
export const onRender = (fn: () => void) => { draw = fn; };
export const render = () => draw();
