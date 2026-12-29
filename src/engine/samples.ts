// Built-in sample images synthesized on a canvas so they load instantaneously
// offline and genuinely test uneven paper lighting, hand wobble, symmetry and
// primitive recognition.

export interface SampleSpec {
  id: string;
  title: string;
  subtitle: string;
  render: () => string; // returns PNG data URL
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d')!];
}

/** Draws a slightly wobbly hand-drawn circle to test primitive snapping. */
function wobblyCircle(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, amp = 2.2) {
  ctx.beginPath();
  const steps = 120;
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const dr = amp * Math.sin(a * 5 + 0.4) + (amp * 0.6) * Math.cos(a * 9 - 0.8);
    const x = cx + (r + dr) * Math.cos(a);
    const y = cy + (r + dr) * Math.sin(a);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

export const SAMPLES: SampleSpec[] = [
  {
    id: 'sketch-compass',
    title: 'Pen sketch on paper',
    subtitle: 'Wobbly lines + uneven lighting',
    render: () => {
      const [c, ctx] = makeCanvas(560, 560);
      // Warm paper with a strong corner shadow gradient
      const g = ctx.createLinearGradient(0, 0, 560, 560);
      g.addColorStop(0, '#f4f0e4');
      g.addColorStop(0.65, '#e2dccb');
      g.addColorStop(1, '#b8b09c');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 560, 560);

      // Subtle paper grain
      ctx.fillStyle = 'rgba(60,50,35,0.025)';
      for (let i = 0; i < 900; i++) {
        const x = (i * 173) % 560, y = (i * 311) % 560;
        ctx.fillRect(x, y, 2, 2);
      }

      // Hand-drawn compass / north-star mark in dark cobalt ink
      ctx.fillStyle = '#182447';
      ctx.strokeStyle = '#182447';

      // Outer ring (drawn as filled annular shape with hand wobble)
      ctx.beginPath();
      const steps = 140;
      for (let i = 0; i <= steps; i++) {
        const a = (i / steps) * Math.PI * 2;
        const r = 195 + 2.8 * Math.sin(a * 6 + 0.3) + 1.5 * Math.cos(a * 11);
        const x = 280 + r * Math.cos(a), y = 280 + r * Math.sin(a);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      for (let i = steps; i >= 0; i--) {
        const a = (i / steps) * Math.PI * 2;
        const r = 168 + 2.4 * Math.sin(a * 5 - 0.5) + 1.4 * Math.cos(a * 9);
        const x = 280 + r * Math.cos(a), y = 280 + r * Math.sin(a);
        ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill('evenodd');

      // Four-point compass star (slightly asymmetric by hand)
      ctx.beginPath();
      const pts = [
        [280, 118], [312, 248], [442, 281], [311, 313],
        [279, 442], [247, 312], [118, 279], [249, 247]
      ];
      pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.closePath();
      ctx.fill();

      // Inner cut-out circle
      ctx.globalCompositeOperation = 'destination-out';
      wobblyCircle(ctx, 280, 280, 32, 1.2);
      ctx.fill();
      ctx.globalCompositeOperation = 'source-over';
      wobblyCircle(ctx, 280, 280, 32, 1.2);
      ctx.fillStyle = '#e7e1d1';
      ctx.fill();

      return c.toDataURL('image/png');
    }
  },
  {
    id: 'geometric-bauhaus',
    title: 'Geometric mark',
    subtitle: 'Circle · triangle · bar',
    render: () => {
      const [c, ctx] = makeCanvas(560, 560);
      ctx.fillStyle = '#f5f3ec';
      ctx.fillRect(0, 0, 560, 560);

      // Terracotta disc (with slight wobble so Logo mode snaps it to a true circle)
      ctx.fillStyle = '#d64527';
      wobblyCircle(ctx, 235, 250, 138, 2.0);
      ctx.fill();

      // Deep ink triangle overlapping
      ctx.fillStyle = '#161618';
      ctx.beginPath();
      ctx.moveTo(295, 130);
      ctx.lineTo(448, 392);
      ctx.lineTo(144, 393);
      ctx.closePath();
      ctx.fill();

      // Cream negative-space eye inside the triangle
      ctx.fillStyle = '#f5f3ec';
      wobblyCircle(ctx, 296, 305, 42, 1.0);
      ctx.fill();

      // Horizontal baseline bar
      ctx.fillStyle = '#161618';
      ctx.fillRect(144, 418, 304, 28);

      return c.toDataURL('image/png');
    }
  },
  {
    id: 'monoline-leaf',
    title: 'Monoline ink drawing',
    subtitle: 'Centre-line stroke extraction',
    render: () => {
      const [c, ctx] = makeCanvas(560, 560);
      ctx.fillStyle = '#f7f5ee';
      ctx.fillRect(0, 0, 560, 560);

      ctx.strokeStyle = '#191918';
      ctx.lineWidth = 7;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // Outer botanical leaf contour
      ctx.beginPath();
      ctx.moveTo(280, 460);
      ctx.bezierCurveTo(150, 380, 125, 220, 280, 95);
      ctx.bezierCurveTo(435, 220, 410, 380, 280, 460);
      ctx.stroke();

      // Central stem
      ctx.beginPath();
      ctx.moveTo(280, 495);
      ctx.lineTo(280, 145);
      ctx.stroke();

      // Symmetric veins
      for (const [y0, dx, dy] of [
        [365, 68, -48],
        [295, 82, -55],
        [225, 60, -44]
      ]) {
        ctx.beginPath();
        ctx.moveTo(280, y0);
        ctx.lineTo(280 - dx, y0 + dy);
        ctx.moveTo(280, y0);
        ctx.lineTo(280 + dx, y0 + dy);
        ctx.stroke();
      }

      return c.toDataURL('image/png');
    }
  },
  {
    id: 'crest-three-tone',
    title: 'Three-colour emblem',
    subtitle: 'Layered shield + negative space',
    render: () => {
      const [c, ctx] = makeCanvas(560, 560);
      ctx.fillStyle = '#f3f1ea';
      ctx.fillRect(0, 0, 560, 560);

      // Hexagon shield in dark forest ink
      ctx.fillStyle = '#152620';
      ctx.beginPath();
      const cx = 280, cy = 280, r = 195;
      for (let i = 0; i < 6; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / 3;
        const x = cx + r * Math.cos(a), y = cy + r * Math.sin(a);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();

      // Warm ochre sun disc
      ctx.fillStyle = '#e09f3e';
      wobblyCircle(ctx, 280, 235, 76, 1.3);
      ctx.fill();

      // Terracotta chevron waves
      ctx.fillStyle = '#c8553d';
      ctx.beginPath();
      ctx.moveTo(150, 325);
      ctx.lineTo(280, 260);
      ctx.lineTo(410, 325);
      ctx.lineTo(410, 378);
      ctx.lineTo(280, 313);
      ctx.lineTo(150, 378);
      ctx.closePath();
      ctx.fill();

      return c.toDataURL('image/png');
    }
  }
];
