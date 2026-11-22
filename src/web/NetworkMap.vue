<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';

const props = defineProps({ workflow: String, activeActor: String });
const canvas = ref(null);
let observer;
const roles = [
  { id: 'vision', label: '视觉', x: -.97, y: -.39, color: '#84b7ff' },
  { id: 'scope', label: '需求', x: .20, y: -.83, color: '#95a5ff' },
  { id: 'sizing', label: '估算', x: .94, y: .12, color: '#78e9ed' },
  { id: 'review', label: '复核', x: -.43, y: .70, color: '#c0a1ff' },
];

function draw() {
  const el = canvas.value;
  if (!el) return;
  const { width, height } = el.getBoundingClientRect();
  if (!width || !height) return;
  const dpr = Math.min(devicePixelRatio || 1, 2);
  el.width = Math.round(width * dpr);
  el.height = Math.round(height * dpr);
  const ctx = el.getContext('2d');
  if (!ctx) return;
  ctx.scale(dpr, dpr);
  const cx = width * .55, cy = height * .52;
  const r = Math.min(height * .42, width * .246);
  const tau = 2 * Math.PI;

  // A tilted orthographic wireframe gives the four model roles a fixed spatial reference.
  function project(lat, lon) {
    const x = Math.cos(lat) * Math.cos(lon), z = Math.cos(lat) * Math.sin(lon);
    const y = Math.sin(lat) * .94 - z * .34;
    return { x: cx + (x * .96 - y * .28) * r, y: cy + (x * .28 + y * .96) * r, z: Math.sin(lat) * .34 + z * .94 };
  }
  function line(a, b, color) {
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.strokeStyle = color; ctx.stroke();
  }
  function dot(x, y, radius, color) {
    ctx.beginPath(); ctx.arc(x, y, radius, 0, tau); ctx.fillStyle = color; ctx.fill();
  }
  for (let x = 12; x < width; x += 26) {
    for (let y = 8; y < height; y += 26) dot(x, y, .8, 'rgba(129,155,249,.25)');
  }
  const glow = ctx.createRadialGradient(cx + r * .2, cy - r * .2, 0, cx, cy, r * 1.6);
  glow.addColorStop(0, 'rgba(68,107,214,.45)');
  glow.addColorStop(.56, 'rgba(70,71,157,.28)');
  glow.addColorStop(1, 'rgba(38,49,99,0)');
  ctx.fillStyle = glow; ctx.fillRect(0, 0, width, height);
  for (let ring = 0; ring < 3; ring++) {
    ctx.beginPath(); ctx.ellipse(cx, cy, r * (1.6 + ring * .19), r * (.38 + ring * .06), -.29, 0, tau);
    ctx.strokeStyle = ['#73aaff78', '#8398ff45', '#7379c833'][ring]; ctx.lineWidth = .8;
    ctx.setLineDash(ring === 2 ? [2, 5] : []); ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.lineWidth = .65;
  for (let lat = -80; lat <= 80; lat += 10) {
    for (let lon = 0; lon < 360; lon += 6) {
      const rad = Math.PI / 180;
      const p = project(lat * rad, lon * rad);
      const opacity = Math.max(.06, (p.z + .23) * .55);
      const color = lat < 5 ? '119,186,255' : '150,142,255';
      line(p, project(lat * rad, (lon + 6) * rad), 'rgba(' + color + ',' + opacity + ')');
      if (lon % 12 === 0) line(p, project((lat + 10) * rad, lon * rad), 'rgba(' + color + ',' + opacity * .8 + ')');
      if (p.z > 0 && lon % 12 === 0) dot(p.x, p.y, 1, 'rgba(164,204,255,' + opacity + ')');
    }
  }
  const nodes = roles.map((role) => ({ ...role, x: cx + role.x * r, y: cy + role.y * r }));
  const edges = props.workflow === 'debate' ? [[0,1],[1,2],[2,3],[3,2]] : [[0,1],[1,2],[2,3]];
  edges.forEach(([from, to]) => {
    const a = nodes[from], b = nodes[to];
    ctx.beginPath(); ctx.moveTo(a.x, a.y);
    ctx.quadraticCurveTo((a.x + b.x) / 2 + (b.y - a.y) * .28, (a.y + b.y) / 2 - (b.x - a.x) * .28, b.x, b.y);
    ctx.strokeStyle = props.activeActor === b.id ? '#b6fff5' : '#a7caff88'; ctx.lineWidth = 1; ctx.stroke();
  });
  nodes.forEach((node) => {
    const active = node.id === props.activeActor;
    ctx.shadowColor = node.color; ctx.shadowBlur = active ? 18 : 9;
    dot(node.x, node.y, active ? 4.6 : 3, node.color);
    ctx.shadowBlur = 0; ctx.strokeStyle = node.color; ctx.lineWidth = .8;
    ctx.beginPath(); ctx.arc(node.x, node.y, active ? 10 : 6.4, 0, tau); ctx.stroke();
    if (width < 225) return;
    const left = node.id === 'vision' || node.id === 'review';
    const end = node.x + (left ? -26 : 26);
    line({x: node.x + (left ? -7 : 7), y: node.y}, {x: end, y: node.y}, node.color);
    ctx.font = '11px "Microsoft YaHei", sans-serif'; ctx.textBaseline = 'middle'; ctx.textAlign = left ? 'right' : 'left';
    ctx.fillStyle = '#c6d9f8'; ctx.fillText(node.label, end + (left ? -4 : 4), node.y);
  });
}
onMounted(() => { observer = new ResizeObserver(draw); observer.observe(canvas.value); draw(); });
onBeforeUnmount(() => observer?.disconnect());
watch(() => [props.workflow, props.activeActor], draw);
</script>

<template><canvas ref="canvas" class="network-map" role="img" aria-label="视觉、需求、估算和复核四个模型角色的协作关系示意"></canvas></template>
