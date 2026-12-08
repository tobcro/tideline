// Plain {x, y, width, height} rectangles, as Mtk.Rectangle and work areas
// have them.

export const rect = ({x, y, width, height}) => ({x, y, width, height});
export const right = r => r.x + r.width;
export const bottom = r => r.y + r.height;

export const sameRect = (a, b) => a && b &&
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

export const intersects = (a, b) =>
    a.x < right(b) && b.x < right(a) && a.y < bottom(b) && b.y < bottom(a);

export const contains = (outer, inner) =>
    outer.x <= inner.x && right(outer) >= right(inner) &&
    outer.y <= inner.y && bottom(outer) >= bottom(inner);

/**
 * Split an area along every edge of the rectangles that falls inside it.
 * Each cell of the resulting grid then lies either inside a rectangle or
 * clear of all of them.
 *
 * @param {object} area
 * @param {object[]} rects
 * @returns {object[]} the cells, row by row
 */
export function gridCells(area, rects) {
    const edges = (start, end, ...values) =>
        [...new Set([start, end, ...values.map(v => Math.clamp(v, start, end))])]
            .sort((a, b) => a - b);
    const xs = edges(area.x, right(area), ...rects.flatMap(r => [r.x, right(r)]));
    const ys = edges(area.y, bottom(area), ...rects.flatMap(r => [r.y, bottom(r)]));

    const cells = [];
    for (let j = 0; j < ys.length - 1; j++) {
        for (let i = 0; i < xs.length - 1; i++) {
            cells.push({
                x: xs[i],
                y: ys[j],
                width: xs[i + 1] - xs[i],
                height: ys[j + 1] - ys[j],
            });
        }
    }
    return cells;
}
