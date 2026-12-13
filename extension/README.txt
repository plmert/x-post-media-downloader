X 帖子媒体一键下载 — MV3 扩展 v1.3.0

v1.3.0 (2026-12-13): 适配 X 撤销全部 data-testid 的改版。
按钮定位改为语义锚点（article + role=group + href + aria-label），
命名时间改用推文 ID snowflake 反推；新旧 DOM 双兼容。

安装（ego / Chrome / Edge 通用）:
1. 打开 chrome://extensions （ego 里地址栏输入即可）
2. 右上角打开「开发者模式」
3. 点「加载已解压的扩展程序」，选择 extension/ 文件夹
4. 刷新 X 页面，操作栏 analytics 与书签之间会出现下载图标
5. 改过代码后，在扩展卡片上点刷新按钮才生效

命名: {@账号}_{时间}[_{帖子标题}][_序号].mp4 / .png / .webp / .jpg
例如 @someone_20261107-1248_帖子标题.mp4
帖子无正文时自动省略标题段，例如 @someone_20261107-1248.mp4

最高清:
- 图片保留原始 format（png / webp / jpg）+ name=orig，不强制转 JPG
- 视频取 variants 里最高码率 MP4；缺 bitrate 时按 URL 中的 /宽x高/ 兜底打分
- 视频封面图不单独下载，避免同一张图下两次

混合帖: 按 article 内所有 /status/<id> 归集媒体，引用帖图片与主帖视频一起下载
诊断: 按钮 title 显示「捕获 N → 提交 N → 成功 N」，可定位是哪一层丢的
多文件: 走 chrome.downloads 逐个下载，不受浏览器「一次点击多个下载」拦截
下载位置: 浏览器下载目录下的 X媒体/ 子目录
权限: 仅 downloads。无远程代码、无遥测、无数据上报。
