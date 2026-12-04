import { str, type GeneratorDef } from '../types';

export const DEFAULT_SHADER = `// Shadertoy-style: write mainImage. Uniforms: iTime, iResolution.
void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = fragCoord / iResolution.xy;
  vec2 p = (fragCoord - 0.5 * iResolution.xy) / iResolution.y;
  float r = length(p);
  float a = atan(p.y, p.x);
  float v = sin(10.0 * r - iTime * 3.0) + sin(a * 4.0 + iTime);
  vec3 col = 0.5 + 0.5 * cos(iTime + uv.xyx * 3.0 + vec3(0.0, 2.0, 4.0) + v);
  fragColor = vec4(col * smoothstep(0.75, 0.2, r), 1.0);
}`;

const VERT = `attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }`;
const HEADER = `precision highp float;
uniform float iTime;
uniform vec3 iResolution;
`;
const FOOTER = `
void main() { vec4 c = vec4(0.0); mainImage(c, gl_FragCoord.xy); gl_FragColor = c; }`;

interface Program {
  program: WebGLProgram | null;
  error: string | null;
  uTime: WebGLUniformLocation | null;
  uRes: WebGLUniformLocation | null;
}

/** One shared WebGL context for every shader layer, to stay under browser context limits. */
class ShaderRunner {
  canvas: HTMLCanvasElement | null = null;
  gl: WebGLRenderingContext | null = null;
  programs = new Map<string, Program>();

  private init(): WebGLRenderingContext | null {
    if (this.gl) return this.gl;
    if (typeof document === 'undefined') return null;
    this.canvas = document.createElement('canvas');
    this.gl = this.canvas.getContext('webgl', { premultipliedAlpha: false, preserveDrawingBuffer: true });
    if (!this.gl) return null;
    const gl = this.gl;
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    return gl;
  }

  compile(code: string): Program {
    const cached = this.programs.get(code);
    if (cached) return cached;
    const gl = this.init();
    const result: Program = { program: null, error: null, uTime: null, uRes: null };
    if (!gl) {
      result.error = 'WebGL unavailable';
      return result;
    }
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(s) ?? 'compile error';
        gl.deleteShader(s);
        throw new Error(log);
      }
      return s;
    };
    try {
      const prog = gl.createProgram()!;
      gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT));
      gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, HEADER + code + FOOTER));
      gl.bindAttribLocation(prog, 0, 'p');
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link error');
      result.program = prog;
      result.uTime = gl.getUniformLocation(prog, 'iTime');
      result.uRes = gl.getUniformLocation(prog, 'iResolution');
    } catch (e) {
      // Line numbers refer to the user's code: the header is 3 lines.
      result.error = String((e as Error).message).replace(/0:(\d+)/g, (_, n) => `line ${Number(n) - 3}`);
    }
    if (this.programs.size > 32) this.programs.clear();
    this.programs.set(code, result);
    return result;
  }

  render(code: string, w: number, h: number, t: number): HTMLCanvasElement | string {
    const prog = this.compile(code);
    if (prog.error || !prog.program) return prog.error ?? 'error';
    const gl = this.gl!;
    const canvas = this.canvas!;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
    gl.useProgram(prog.program);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.uniform1f(prog.uTime, t);
    gl.uniform3f(prog.uRes, w, h, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return canvas;
  }
}

export const shaderRunner = new ShaderRunner();

export const shader: GeneratorDef = {
  kind: 'shader',
  label: 'GLSL shader',
  category: 'Code',
  description: 'Custom fragment shader with iTime and iResolution (Shadertoy style).',
  params: [{ key: 'code', label: 'Fragment shader', type: 'code', default: DEFAULT_SHADER }],
  single: true,
  draw(ctx, w, h, f, p, cache) {
    // Render at reduced resolution for speed; the compositor scales it up.
    const sw = Math.max(8, Math.round(w / 2));
    const sh = Math.max(8, Math.round(h / 2));
    const out = shaderRunner.render(str(p, 'code', DEFAULT_SHADER), sw, sh, f.t);
    if (typeof out === 'string') {
      cache.error = out;
      ctx.fillStyle = '#2a0008';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#ff6b81';
      ctx.font = `${Math.max(10, h * 0.05)}px monospace`;
      ctx.textBaseline = 'top';
      out.split('\n').slice(0, 6).forEach((l, i) => ctx.fillText(l.slice(0, 80), w * 0.04, h * 0.05 + i * h * 0.07));
      return;
    }
    cache.error = null;
    ctx.drawImage(out, 0, 0, w, h);
  },
};
