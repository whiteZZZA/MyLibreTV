'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';

type Weather = 'sunny' | 'rain' | 'snow' | 'night';
type WeatherMode = Weather | 'auto';
const WEATHER_KEY = 'libretv-weather-scene';
const desktop = process.env.LIBRETV_NATIVE_BUILD === '1';
const WEATHER_ORDER: Weather[] = ['sunny', 'rain', 'snow', 'night'];
const WEATHER_LABELS: Record<WeatherMode, string> = {
  sunny: '☀️ 晴天',
  rain: '🌧️ 下雨',
  snow: '❄️ 下雪',
  night: '🌙 星空夜晚',
  auto: '🔄 自动轮播',
};
const WeatherContext = createContext<{
  mode: WeatherMode;
  scene: Weather;
  setMode: (mode: WeatherMode) => void;
}>({ mode: 'sunny', scene: 'sunny', setMode: () => {} });

/** The scene is independent of playback and the user's light/dark theme. */
export function WeatherSceneProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<WeatherMode>('sunny');
  const [autoIndex, setAutoIndex] = useState(0);
  const pathname = usePathname();
  const isHome = pathname === '/';
  const scene = mode === 'auto' ? WEATHER_ORDER[autoIndex] : mode;

  useEffect(() => {
    try {
      const stored = localStorage.getItem(WEATHER_KEY);
      if (stored && (stored === 'auto' || WEATHER_ORDER.includes(stored as Weather))) {
        setModeState(stored as WeatherMode);
      }
    } catch { /* browser storage may be unavailable */ }
  }, []);

  useEffect(() => {
    if (mode !== 'auto' || !isHome) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) setAutoIndex((i) => (i + 1) % WEATHER_ORDER.length);
    }, 75_000);
    return () => window.clearInterval(timer);
  }, [mode, isHome]);

  const setMode = (next: WeatherMode) => {
    if (next === 'auto') setAutoIndex(0);
    setModeState(next);
    try { localStorage.setItem(WEATHER_KEY, next); } catch { /* optional persistence */ }
  };

  return (
    <WeatherContext.Provider value={{ mode, scene, setMode }}>
      <CrayonDoodles scene={isHome ? scene : 'sunny'} active={isHome} />
      {children}
    </WeatherContext.Provider>
  );
}

/** Native select works with both desktop keyboard and mobile touch. */
export function WeatherControl() {
  const { mode, scene, setMode } = useContext(WeatherContext);
  return (
    <label className="weather-control">
      <span className="sr-only">背景场景</span>
      <select
        value={mode}
        onChange={(e) => setMode(e.target.value as WeatherMode)}
        aria-label="背景场景"
        title={mode === 'auto' ? '自动轮播：' + WEATHER_LABELS[scene] : '切换背景场景'}
      >
        {(['sunny', 'rain', 'snow', 'night', 'auto'] as WeatherMode[]).map((value) => (
          <option key={value} value={value}>{WEATHER_LABELS[value]}</option>
        ))}
      </select>
    </label>
  );
}

function CrayonDoodles({ scene, active }: { scene: Weather; active: boolean }) {
  const [snowmanReady, setSnowmanReady] = useState(false);
  useEffect(() => {
    setSnowmanReady(false);
    if (scene !== 'snow') return;
    const snowman = new Image();
    snowman.src = '/images/weather-snowman.png';
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (media.matches || desktop) {
      setSnowmanReady(true);
      return;
    }
    const timeout = window.setTimeout(() => setSnowmanReady(true), 40_000);
    return () => window.clearTimeout(timeout);
  }, [scene]);

  return (
    <div className="crayon-scene" data-weather={scene} aria-hidden="true">
      <div className="crayon-scene-art">
        <div className="weather-layer weather-layer-sun" />
        <div className="weather-layer weather-layer-rain" />
        <div className="weather-layer weather-layer-snow" />
        <div className="weather-layer weather-layer-night" />
        {scene === 'snow' && snowmanReady && (
          // eslint-disable-next-line @next/next/no-img-element
          <img className="weather-snowman" src="/images/weather-snowman.png" alt="" />
        )}
      </div>
      <div className="crayon-scene-tint" />
      {active && !desktop && scene === 'sunny' && (
        <div className="crayon-scene-motion">
          <span className="scene-fleck scene-fleck-1" />
          <span className="scene-fleck scene-fleck-2" />
          <span className="scene-fleck scene-fleck-3" />
          <span className="scene-fleck scene-fleck-4" />
          <span className="scene-fleck scene-fleck-5" />
        </div>
      )}
      {active && scene !== 'sunny' && <WeatherCanvas key={scene} weather={scene} />}
    </div>
  );
}

type Particle = { x: number; y: number; speed: number; size: number; phase: number; alpha: number };
type Ripple = { x: number; y: number; life: number; size: number };

function WeatherCanvas({ weather }: { weather: Exclude<Weather, 'sunny'> }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    let width = 0, height = 0, last = 0, frame = 0;
    let particles: Particle[] = [];
    let ripples: Ripple[] = [];
    const random = (a: number, b: number) => a + Math.random() * (b - a);

    const particle = (fromTop = false): Particle => {
      const isRain = weather === 'rain';
      if (weather === 'night') {
        return { x: random(.025, .46) * width, y: random(.035, .32) * height,
          speed: random(.4, 1.4), size: random(.75, 2), phase: random(0, Math.PI * 2), alpha: random(.35, .85) };
      }
      return {
        x: random(-50, width + 60),
        y: fromTop ? random(-90, -10) : random(0, height),
        speed: isRain ? random(460, 860) : random(36, 105),
        size: isRain ? random(13, 27) : random(1.4, 4.2),
        phase: random(0, Math.PI * 2), alpha: random(.25, .83),
      };
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      width = rect.width; height = rect.height;
      const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.max(1, Math.round(width * ratio));
      canvas.height = Math.max(1, Math.round(height * ratio));
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      const count = weather === 'night' ? 24 : Math.floor(Math.min(weather === 'rain' ? 170 : 108, Math.max(35, width * height / (weather === 'rain' ? 9000 : 15000))));
      particles = Array.from({ length: count }, () => particle());
      ripples = [];
    };

    const paint = (now: number) => {
      frame = 0;
      if (media.matches || document.hidden || (desktop && !document.hasFocus())) return;
      if (now - last < (desktop ? 65 : 27)) { frame = requestAnimationFrame(paint); return; }
      const dt = Math.min(.065, last ? (now - last) / 1000 : .032);
      last = now;
      context.clearRect(0, 0, width, height);
      if (weather === 'rain') {
        for (let i = 0; i < particles.length; i++) {
          const p = particles[i];
          p.x -= dt * p.speed * .22; p.y += dt * p.speed;
          context.strokeStyle = 'rgba(220, 237, 250, ' + p.alpha.toFixed(2) + ')';
          context.lineWidth = 1.2;
          context.beginPath(); context.moveTo(p.x, p.y); context.lineTo(p.x + p.size * .22, p.y - p.size); context.stroke();
          if (p.y > height + p.size || p.x < -50) particles[i] = particle(true);
        }
        // Soft water ripples restricted to the open left foreground road.
        if (ripples.length < 9 && Math.random() < .11) {
          ripples.push({ x: random(.035, .27) * width, y: random(.73, .97) * height, life: 0, size: random(6, 15) });
        }
        ripples = ripples.filter((r) => r.life < 1);
        for (const r of ripples) {
          r.life += dt * 1.4;
          context.strokeStyle = 'rgba(210, 229, 244, ' + Math.max(0, .5 * (1 - r.life)).toFixed(2) + ')';
          context.lineWidth = 1;
          context.beginPath(); context.ellipse(r.x, r.y, Math.max(1, r.size * r.life), Math.max(.5, r.size * r.life * .34), 0, 0, Math.PI * 2); context.stroke();
        }
      } else if (weather === 'snow') {
        for (let i = 0; i < particles.length; i++) {
          const p = particles[i];
          p.phase += dt * .8;
          p.x += Math.sin(p.phase) * dt * 25; p.y += dt * p.speed;
          context.beginPath(); context.fillStyle = 'rgba(255, 255, 255, ' + p.alpha.toFixed(2) + ')';
          context.arc(p.x, p.y, p.size, 0, Math.PI * 2); context.fill();
          if (p.y > height + p.size || p.x < -50 || p.x > width + 60) particles[i] = particle(true);
        }
      } else {
        for (const p of particles) {
          const glow = p.alpha * (.28 + .72 * (Math.sin(now / 950 * p.speed + p.phase) + 1) / 2);
          context.fillStyle = 'rgba(255, 244, 208, ' + glow.toFixed(2) + ')';
          context.beginPath(); context.arc(p.x, p.y, p.size, 0, Math.PI * 2); context.fill();
        }
      }
      frame = requestAnimationFrame(paint);
    };
    const stop = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0; last = 0;
      context.clearRect(0, 0, width, height);
    };
    const resume = () => {
      stop();
      if (!document.hidden && !media.matches) frame = requestAnimationFrame(paint);
    };
    resize(); resume();
    if (desktop) {
      window.addEventListener('blur', stop);
      window.addEventListener('focus', resume);
    }
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', resume);
    media.addEventListener('change', resume);
    return () => {
      stop();
      window.removeEventListener('resize', resize);
      window.removeEventListener('blur', stop);
      window.removeEventListener('focus', resume);
      document.removeEventListener('visibilitychange', resume);
      media.removeEventListener('change', resume);
    };
  }, [weather]);

  return <canvas ref={ref} className="weather-canvas" aria-hidden="true" />;
}
