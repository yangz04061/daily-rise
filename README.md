# 每日跃升 · Daily Rise

一个无需账户的本地优先学习应用：每天读一则英文新闻、读一段文学作品，并录制 1–3 分钟英语演讲。

## 本机运行

需要 Python 3.9 或更新版本，无需安装依赖。在项目目录运行：

```powershell
python server.py
```

然后用浏览器打开 <http://127.0.0.1:8765>。可用 `python server.py --port 9000` 更换本地端口。本机默认仅监听 `127.0.0.1`；Docker 启动命令才会用 `--host 0.0.0.0` 在容器内监听。运行测试：

```powershell
python -m unittest discover -s tests -v
```

## 群晖 NAS 部署

需要支持 Docker / **Container Manager** 的群晖型号，以及 Git、Docker Compose（通常随 Container Manager 提供）。NAS 需要联网以首次拉取 Python 镜像并获取新闻；应用本身不需要数据库，也不需要 NAS 数据卷。代码位于私有仓库 [yangz04061/daily-rise](https://github.com/yangz04061/daily-rise)，NAS 首次拉取前需要配置只读访问权限。

1. 在 NAS 的 File Station 中准备一个有写入权限的目录，例如 `/volume1/docker`。启用 SSH 后以有管理权限的账号登录 NAS（如 `ssh NAS_USER@NAS_IP`）。在 NAS 上生成专用于此仓库的 SSH 密钥：

   ```sh
   mkdir -p "$HOME/.ssh"
   chmod 700 "$HOME/.ssh"
   ssh-keygen -t ed25519 -f "$HOME/.ssh/daily-rise-deploy" -C "daily-rise-nas"
   cat "$HOME/.ssh/daily-rise-deploy.pub"
   ```

   将输出的**公钥**添加至 GitHub 仓库 **Settings → Deploy keys → Add deploy key**，保持 *Allow write access* 关闭；私钥不要复制到仓库，也不要把 GitHub Token 写进代码或命令历史。

2. 回到 NAS 的 SSH 终端，在准备好的目录中拉取并启动：

   ```sh
   cd /volume1/docker
   GIT_SSH_COMMAND="ssh -i $HOME/.ssh/daily-rise-deploy -o IdentitiesOnly=yes" git clone git@github.com:yangz04061/daily-rise.git daily-rise
   cd daily-rise
   git config core.sshCommand "ssh -i $HOME/.ssh/daily-rise-deploy -o IdentitiesOnly=yes"
   sudo docker compose up -d --build
   sudo docker compose ps
   curl -fsSI http://127.0.0.1:8765/
   ```

   若 NAS 无法使用 `docker compose` 命令，可以在 **Container Manager → 项目 → 新增** 中把仓库目录设为项目路径，来源选择上传 `docker-compose.yml` 或将其内容粘贴到编辑器，然后构建并启动。容器的健康检查访问应用首页，不依赖外部新闻源；确认新闻能用还需要从浏览器打开应用查看新闻页。

3. Compose 默认把 NAS 的 `8765` 端口**只绑定在 NAS 本机**，局域网设备不能直接用 `http://NAS_IP:8765` 打开。请在 DSM 的 **控制面板 → 登录门户 → 高级 → 反向代理**中创建规则：来源为 **HTTPS、你的域名、443**，目的地为 **HTTP、127.0.0.1、8765**，并在 DSM **控制面板 → 安全性 → 证书**中为该域名配置浏览器信任的证书。通过 `https://你的域名/` 访问，使用域名根路径而非 `/daily-rise/` 之类的子路径；建议只开放给受控用户或通过 VPN 访问。应用没有登录功能，不要未经访问控制就公开到互联网。若宿主机 `8765` 已占用，可改 `docker-compose.yml` 中的宿主端口并同步修改反向代理目标。

4. 后续更新只需在 NAS 的仓库目录执行：

   ```sh
   git pull --ff-only
   sudo docker compose up -d --build
   sudo docker compose ps
   ```

   如需查看失败原因：`sudo docker compose logs --tail=100 daily-rise`。更换 Python 基础镜像版本时可先运行 `sudo docker compose build --pull` 再启动。

手机、电脑通过 NAS 域名使用麦克风和离线功能时必须使用**可信 HTTPS**；普通 `http://NAS_IP` 不是浏览器认可的安全来源。原先在 `http://127.0.0.1:8765` 的练习记录不会自动迁移到新的 HTTPS 域名，不同设备的记录也不会互相同步。NAS 更新容器不会删除同一浏览器、同一域名下的本地记录，但清除浏览器数据会删除它们。

## 当前功能

- **要点新闻**：通过本地服务读取 BBC News 的科技、商业、国际、科学 RSS；显示原始英文标题、简述、发布时间和原文链接。点击“标为已读”记录每日新闻练习，也可将新闻选为演讲话题。服务端缓存 5 分钟，手动“重新获取”会绕过缓存。网络或来源不可用时明确显示错误，不冒充实时新闻。
- **文学阅读**：提供五篇起步选段，其中经典原作来自已进入公有领域的文学作品，另有一篇明确标注的寓言改写。可以朗读、收藏选中的句子、记录阅读完成状态，或以作品问题为演讲题。阅读书架会随日期轮换推荐，也可自行切换。
- **英语演讲与复盘**：用新闻或文学问题组织“观点—理由—例子—总结”，录音后可回放、下载、删除；满 1 分钟且完成同一话题的文字复盘后，才计入当日演讲任务。短录音仍可回放，重录会替换当天录音。可手动输入英文表达或主动使用浏览器语音转写，再查看文字结构和语速估算建议。反馈**不**评判发音、口音或语法准确性。
- **成长记录**：今日任务、最近七天、连续完成天数、句子收藏和演讲录音回放；可一键清除本地记录。
- **离线使用**：首次成功访问后，页面与内置文学选段可离线打开；实时新闻需要网络连接。

## 数据与内容

进度和文字保存在本机浏览器的 `localStorage`，录音保存在 `IndexedDB`；本应用不上传它们。只有主动点击“语音转写”时才使用浏览器的语音识别能力，它可能联系浏览器厂商的在线服务。清理浏览器数据、更换设备或使用隐私模式可能丢失记录；重要录音请自行下载。

新闻摘要来自 BBC News RSS，不由本应用翻译或自行编造；转载和商业化使用前应确认新闻源的授权条款。文学原作链接指向 Project Gutenberg，寓言改写附背景链接。第一版的书架内容有限，暂未提供自动翻译、云同步或可靠的发音评分。
