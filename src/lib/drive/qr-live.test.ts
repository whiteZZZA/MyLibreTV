import { expect, it } from 'vitest';
import { createChallenge } from './login';

// 手动验证二维码接口，只检查图片类型，不输出二维码、登录令牌或会话值。
for (const drive of ['quark', 'baidu'] as const) {
  it.skipIf(process.env.LIBRETV_TEST_DRIVE_QR !== '1')(
    drive + ' login image',
    async () => {
      const { qr } = await createChallenge(drive);
      expect(qr.startsWith('data:image/') && qr.length > 800).toBe(true);
    },
    26000,
  );
}
