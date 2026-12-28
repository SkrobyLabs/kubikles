import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PNG } from 'pngjs';

// WebKit can report a solid CSS border while a sticky cell paints over it.
// Probe the PNG at each edge, allowing for subpixel rounding, zoom and Retina.
// Compare with the adjacent flat fills to avoid depending on a color profile.
export async function checkRowEdges(file, shot, evaluate) {
    const { left, right, edges } = await evaluate(`
        const scroller = q('.resource-body [data-virtuoso-scroller]');
        const left = scroller.getBoundingClientRect().left;
        const right = left + scroller.clientWidth * Number(document.body.style.zoom);
        const edges = [q('.resource-body thead'), q('.resource-body tr[data-index]')]
            .map(el => el.getBoundingClientRect().bottom);
        return { left, right, edges };
    `);
    const { data, width, height } = PNG.sync.read(readFileSync(file));
    const scale = width / shot.width;
    assert.equal(scale, height / shot.height);
    const contrast = (a, b) => Math.abs(data[a] - data[b]) + Math.abs(data[a+1] - data[b+1]) + Math.abs(data[a+2] - data[b+2]);
    const stride = width * 4;
    const start = Math.ceil((left + 3) * scale), end = Math.floor((right - 3) * scale);
    assert.ok(end > start);
    shot.edges = edges.map(y => {
        let painted = 0;
        for (let x = start; x < end; x++) {
            const above = Math.round((y - 4) * scale) * stride + x * 4;
            const below = Math.round((y + 3) * scale) * stride + x * 4;
            for (let row = Math.floor((y - 2) * scale); row <= Math.ceil((y + 1) * scale); row++) {
                const point = row * stride + x * 4;
                if (contrast(point, above) >= 18 && contrast(point, below) >= 18) {
                    painted++;
                    break;
                }
            }
        }
        return { y, coverage: painted / (end - start) };
    });
    for (const edge of shot.edges)
        assert.ok(edge.coverage > 0.98, `${shot.name} has a broken separator at ${edge.y} (${Math.round(edge.coverage * 100)}% painted)`);
}
