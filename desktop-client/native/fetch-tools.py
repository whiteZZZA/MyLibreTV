import concurrent.futures,hashlib,pathlib,shutil,urllib.request,zipfile,time,subprocess
root=pathlib.Path(__file__).resolve().parent/'tools'
root.mkdir(exist_ok=True)
def download(item):
 name,url,digest=item
 f=root/name
 for attempt in range(3):
  try:
   if not f.exists() or (digest and hashlib.file_digest(f.open('rb'),'sha256').hexdigest()!=digest):
    with urllib.request.urlopen(url,timeout=90) as resp, f.with_suffix('.part'+f.suffix).open('wb') as out:
     shutil.copyfileobj(resp,out,1024*512)
     if resp.headers.get('Content-Length'): assert out.tell()==int(resp.headers['Content-Length'])
    f.with_suffix('.part'+f.suffix).replace(f)
   h=hashlib.file_digest(f.open('rb'),'sha256').hexdigest()
   print(name,f.stat().st_size,h,flush=True)
   if digest and h!=digest:raise ValueError('hash mismatch')
   if name.endswith('.zip'):
    with zipfile.ZipFile(f) as z:
     for m in z.namelist():
      if name=='node.zip' and m.split('/')[-1] not in ('node.exe','LICENSE'):continue
      if name=='libmpv.zip' and not ('build/x64/' in m or m.endswith('.nuspec')):continue
      if name=='sdk.zip' and not (m.startswith('lib/net462/') or m.endswith('win-x64/native/WebView2Loader.dll') or m.lower().endswith('.txt')):continue
      z.extract(m,root/name[:-4])
   return
  except Exception as e:print(name,repr(e),flush=True);time.sleep(1)
 raise RuntimeError(name)
with concurrent.futures.ThreadPoolExecutor(6) as pool:
 list(pool.map(download,[
 ('node.zip','https://nodejs.org/dist/v22.24.0/node-v22.24.0-win-x64.zip','4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366'),
 ('libmpv.zip','https://api.nuget.org/v3-flatcontainer/endpne.libmpv.windows/0.41.0/endpne.libmpv.windows.0.41.0.nupkg','99811fa17d8d14c64c5f35a230d8f77faab63aaa85097f67d272f781e677c252'),
 ('sdk.zip','https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.4314.35/microsoft.web.webview2.1.0.4314.35.nupkg','90778deb1b77e36292828b4b5833c9255c27533f40e0ddd55891ae718944edc4'),
 ('nsis.zip','https://github.com/tauri-apps/binary-releases/releases/download/nsis-3.11/nsis-3.11.zip','c7d27f780ddb6cffb4730138cd1591e841f4b7edb155856901cdf5f214394fa1'),
 ('webview-bootstrap.exe','https://go.microsoft.com/fwlink/p/?LinkId=2124703',''),
 ('webview.exe','https://go.microsoft.com/fwlink/?linkid=2124701','')]))
