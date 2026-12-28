import type { Config } from 'tailwindcss';

/**
 * 语义化颜色 token：全部通过 CSS 变量驱动，支持亮暗主题切换。
 * 蜡笔小新主题：亮色 = 奶油纸黄画纸，暗色 = 深蓝黑 + 暖黄点缀；
 * 强调色 = 蜡笔黄（主按钮）+ 动感超人蓝（链接/选中），描边/硬阴影由 --c-outline / --c-shadow 驱动。
 */
const config: Config = {
  darkMode: 'class',
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        display: ['"Baloo 2"', '"ZCOOL KuaiLe"', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', 'sans-serif'],
      },
      colors: {
        page: 'rgb(var(--c-page) / <alpha-value>)',
        surface: {
          DEFAULT: 'rgb(var(--c-surface) / <alpha-value>)',
          raised: 'rgb(var(--c-surface-raised) / <alpha-value>)',
        },
        card: 'rgb(var(--c-card) / <alpha-value>)',
        chip: 'rgb(var(--c-chip) / <alpha-value>)',
        hover: 'rgb(var(--c-hover) / <alpha-value>)',
        line: 'rgb(var(--c-line) / <alpha-value>)',
        content: 'rgb(var(--c-content) / <alpha-value>)',
        muted: 'rgb(var(--c-muted) / <alpha-value>)',
        faint: 'rgb(var(--c-faint) / <alpha-value>)',
        accent: {
          DEFAULT: 'rgb(var(--c-accent) / <alpha-value>)',
          hover: 'rgb(var(--c-accent-hover) / <alpha-value>)',
        },
        // 蜡笔黄（主按钮/强调填充）与其上的文字色
        crayon: 'rgb(var(--c-crayon) / <alpha-value>)',
        'on-crayon': 'rgb(var(--c-on-crayon) / <alpha-value>)',
        // 蜡笔描边（手绘勾线）与硬阴影颜色
        outline: 'rgb(var(--c-outline) / <alpha-value>)',
        // 小葵粉（收藏/喜爱）、蜡笔绿（在线/成功标记）固定色，不随主题切换语义
        'crayon-pink': 'rgb(var(--c-crayon-pink) / <alpha-value>)',
        'crayon-green': 'rgb(var(--c-crayon-green) / <alpha-value>)',
        'crayon-red': 'rgb(var(--c-crayon-red) / <alpha-value>)',
        // 语义状态色：随亮/暗主题切换，替代直接使用 red/green/amber 等调色板
        danger: {
          DEFAULT: 'rgb(var(--c-danger) / <alpha-value>)',
          hover: 'rgb(var(--c-danger-hover) / <alpha-value>)',
        },
        success: 'rgb(var(--c-success) / <alpha-value>)',
        warning: 'rgb(var(--c-warning) / <alpha-value>)',
        info: 'rgb(var(--c-info) / <alpha-value>)',
        rating: 'rgb(var(--c-rating) / <alpha-value>)',
        // accent 实心底上的文字色：亮色=白、暗色=深（霓虹蓝底对白字对比度不足）
        'on-accent': 'rgb(var(--c-on-accent) / <alpha-value>)',
        // 实心状态底色（配白字），比语义色更深一档保证对比度
        'danger-solid': 'rgb(var(--c-danger-solid) / <alpha-value>)',
        'success-solid': 'rgb(var(--c-success-solid) / <alpha-value>)',
        'warning-solid': 'rgb(var(--c-warning-solid) / <alpha-value>)',
        'info-solid': 'rgb(var(--c-info-solid) / <alpha-value>)',
      },
      keyframes: {
        'fade-in': { from: { opacity: '0' }, to: { opacity: '1' } },
        'slide-up': {
          from: { opacity: '0', transform: 'translateY(8px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
        'pop-in': {
          '0%': { opacity: '0', transform: 'translateY(8px) scale(0.96)' },
          '60%': { transform: 'translateY(-2px) scale(1.01)' },
          '100%': { opacity: '1', transform: 'translateY(0) scale(1)' },
        },
        'float-slow': {
          '0%, 100%': { transform: 'translateX(0)' },
          '50%': { transform: 'translateX(24px)' },
        },
        'spin-slow': {
          from: { transform: 'rotate(0deg)' },
          to: { transform: 'rotate(360deg)' },
        },
      },
      animation: {
        'fade-in': 'fade-in 0.2s ease-out',
        'slide-up': 'slide-up 0.25s ease-out',
        'pop-in': 'pop-in 0.3s cubic-bezier(0.34, 1.56, 0.64, 1) both',
        'float-slow': 'float-slow 14s ease-in-out infinite',
        'spin-slow': 'spin-slow 60s linear infinite',
      },
      transitionTimingFunction: {
        'pop': 'cubic-bezier(0.34, 1.56, 0.64, 1)',
      },
    },
  },
  plugins: [],
};

export default config;
