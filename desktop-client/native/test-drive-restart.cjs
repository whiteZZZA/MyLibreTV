// Offline smoke test of actual application restarts, no personal profiles.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const dest = path.resolve(process.argv[2]);
const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'ltv-restart-'));
try {
  let device = '';
  for (const phase of ['signin','restore','signed-out']) {
    const r = spawnSync(process.execPath,[path.join(__dirname,'test-installed.cjs'),dest,'--drive-restart',phase], {
      stdio:['ignore','pipe','pipe','pipe'],windowsHide:true,encoding:'utf8',timeout:60000,
      env:{...process.env,LTV_DATA:temp,LTV_TEST_DEVICE:device},
    });
    if(r.status!==0)throw Error(phase+': '+(r.error || r.stderr || r.stdout || 'failed'));
    if(phase==='signin'){
      device = r.output[3];
      assert.ok(/^; ltv_cloud_8098=[\da-f-]{36}$/.test(device));
      const folder = path.join(temp,'DriveSessions-v1');
      const files = fs.readdirSync(folder);
      assert.equal(files.length,1);
      assert.equal(fs.readFileSync(path.join(folder,files[0])).includes('synthetic-netdisk'),false);
    }
    if(phase==='restore') assert.equal(fs.readdirSync(path.join(temp,'DriveSessions-v1')).length,0);
  }
  console.log('PASS: Baidu fixture login, encrypted storage, restart, logout and second restart across 3 processes');
} finally {
  fs.rmSync(temp,{recursive:true,force:true});
}