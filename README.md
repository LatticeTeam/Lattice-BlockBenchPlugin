# Lattice Model Components

This repository contains the standalone Blockbench plugin, its tests, and a
small demo project. The plugin file is loaded directly by Blockbench; no build
step is required.

将 `lattice_model_components.js` 通过 Blockbench 的“文件 → 插件 → 从文件加载插件”安装。网页和桌面版均使用这一个文件，不需要构建插件。最低版本声明为 **5.1.0**：原生元素面板依赖 `property.merge` 合并属性补丁（5.1.0-beta.1 引入；5.0.x 为直接赋值，编辑不生效），且 5.1.0 的 `VersionUtil` 不接受 `5.1.0-beta.1` 形式的最低版本，所以声明稳定版 `5.1.0`。已在 Blockbench v5.1.0-beta.1、v5.1.0 与 v5.2.4 的官方源码构建版验证（加载、LATTICE 面板、元素面板字段与添加元素下拉、光源/粒子源创建编辑、线框/预览均通过）；v5.0.7 对照失败。注意 v5.1.0 默认 314px 的窄右栏下，部分较长中文标签会把嵌套表单控件挤到视口外，拖宽右栏即可操作（v5.2.2 起测量方式改进后默认栏宽也可见）。

打开模型后使用“工具”菜单（IK、粒子源与光源的编辑入口在 LATTICE 侧栏与原生面板）：

- **IK 配置 / 物理配置 / 同步设置**：LATTICE 侧栏页签。IK 页签中无 IK 时显示 lib IK 空面板，从“添加”工具栏新建 IK 链、目标或 HINGE 关节；已有资产时编辑链、role、轴框架、角度/平移限位与 DLS 参数，点“校验并应用 lib IK”。IK 预览开关位于页签上方。点击视口中的水滴形骨骼或模型体块选择所属组；骨骼宽钝端表示根部，尖端表示尾部。
- **编辑物理骨骼 / 物理配置模式**：同一侧栏批量设置球/盒/胶囊、偏移、旋转、质量、阻尼、摩擦、碰撞过滤与父刚体关节。盒尺寸为三个半长；胶囊 X 为半径、Y 为圆柱段长度。视口提供位置、旋转、尺寸手柄；骨骼枢轴与刚体参数都有数值输入，父级骨骼可点“点选骨骼”拾取。
- **添加Lattice粒子源 / 添加Lattice光源**：在大纲（Outliner）“添加元素”下拉菜单（`+` 按钮的箭头）中新增的两个入口，创建原生 Locator 并自动选中。粒子源与光源的所有参数随后在 Blockbench 原生“元素”面板（变换面板旁的“元素”页签）中编辑，控件全部使用原生 Property/Number/Select/Checkbox/Vector/Color 组件；面板默认与页签同高、内容超出时内部滚动，拖动下方分隔条可调整面板高度，滚动可视范围跟随拖拽结果变化（内容不足时不留死空白），长表单不会把下方“大纲”面板挤出窗口。粒子源支持发射率、寿命、喷射速度/角度、尺寸、颜色（含预设调色板）、加速度、纹理 ID 和 local/world 空间，光源支持点/矩形面/球形体积/聚光灯、HEX/色温、强度、作用半径、面光尺寸/双面发光、聚光内外半角与阴影、体积介质参数。喷射方向为定位点局部 +Y，聚光灯零旋转朝局部 +Z。
- **光源范围线框**：任何光源定位点在视口中始终以橙色纯线框渲染影响范围（点/体积光为影响球三正交圆，面光为矩形棱柱，聚光灯为纯线条锥桶：外圈圆 + 汇聚到光源起点的射线，另绘内半角圈），随位置/旋转/角度参数实时更新，元素隐藏或删除后自动清理，不遮挡原生选择框。
- **组件 JSON**：修改高级参数及逐链节限制，未知字段会保留。
- **开始/停止预览**：直接在模型视窗预览 IK、次级骨骼摆动和粒子。编辑、保存、导出、切项目、Undo 或卸载会停止预览并恢复姿态。

先打开[演示工程](examples/rig.bbmodel)，运行预览，再选择 `tip`、`tail` 或 `exhaust` 编辑参数。参数编辑支持 Undo/Redo。

### 快速上手

1. **IK**：切到 IK 配置页签，从“添加”菜单创建 lib IK 链（选择 base、tip 与目标；目标可为任意层级的空 Group，留空会新建空 Group），再编辑各关节与 DLS 参数并点“校验并应用 lib IK”。旧版 `components.ik` 的界面编辑已移除，不再提供新建或拖动旧目标。
2. **物理**：选择骨骼，切到物理配置，点“一键启用物理”。常用的碰撞体、尺寸、质量和角阻尼直接显示；改好参数点“应用并预览”，一次完成应用与预览。
3. **菱形机构**：旧版菱形闭环编辑已移除；已有工程中的闭环数据仍会参与预览与导出。新模型请使用 lib IK。
4. **精调与批量**：枢轴、层级、关节、碰撞过滤在物理页签的“高级设置”中。单根骨骼直接改值；Ctrl/⌘ 或 Shift 多选时，修改自动勾选对应字段，其余值保持各自设置。点“应用修改”也可只保存参数；“放弃修改”清除尚未应用的输入。

中文版教学视频可在本地复现录制，默认输出 `build/reports/tutorial/tutorial.mp4`（1080p、中文字幕与鼠标提示；macOS 使用本机语音配音）：

```sh
BLOCKBENCH_URL=http://127.0.0.1:8794 \
NODE_PATH=/path/to/playwright/node_modules \
npm run record-demo
```

输出目录还包含分步截图、SRT 字幕、步骤说明、起始/完成工程与检查报告。`LATTICE_TUTORIAL_OUTPUT` 指定输出目录，`LATTICE_TUTORIAL_VOICE=off` 关闭配音；非 macOS 默认只录字幕。演示使用仓库模型，不读取用户私有模型。自动同步部分演示设置入口，完整同步需桌面版与游戏客户端。

批量编辑时，每个参数名前的勾选表示“应用此字段”；修改输入框会自动勾选。未勾选字段保留每根骨骼自己的值，混合值会有提示。点击“应用到 N 根骨骼”会先验证整个模型，再生成一次可撤销的修改。Esc 取消关系拾取或正在进行的手柄拖动。“父级骨骼”修改组层级；“父级刚体”设置物理关节，两者独立。

旧版连杆控制点、`components.ik` 与菱形闭环的界面编辑均已移除；已有旧版数据仍按原样加载、预览和导出，但不再提供新建或修改入口。物理配置页签可打开“只显示所选与关联骨骼”。旧版 IK 是固定杆长的旋转 IK；新模型请使用 lib IK，套筒与活塞需要先拆成独立组并标定枢轴。

## 模型蒙皮

打开[蒙皮示例](examples/skinned-ribbon.bbmodel)，切到动画模式播放 `bend`。网格两端分别跟随 `lower` 和 `upper`，中间三排顶点对 `upper` 的权重依次为 25%、50%、75%。

1. 在支持 Mesh 的工程中进入编辑模式。选择一个网格的顶点，或切到物体选择模式选中整个网格。需要柔性变形的立方体可先转换为网格并在关节附近加边。
2. 打开 **工具 → Lattice：模型蒙皮**，也可以从网格右键菜单进入。选择最多四根骨骼，填相对权重。比如填 1 和 3，确认后会保存为 25% 和 75%。
3. 多选时，“统一设置”会覆盖所有选中顶点。“逐顶点保留最强四项并归一化”会分别整理每个顶点已有的权重。“清除权重”恢复父级绑定。每次确认可单独撤销。
4. 保存为完整的 `.bbmodel`。游戏端需要支持蒙皮的 Lattice 加载器。Java 和 Bedrock 原生几何导出继续使用原有绑定方式。

**原生 Armature** 适合用笔刷绘制权重。在通用模型里添加 Armature，把 Mesh 拖到 Armature 直属层级，使用 Blockbench 的自动计算权重或权重笔刷。插件直接读写原生骨骼的 `vertex_weights`。绘制后建议对整个网格执行逐顶点归一化，再到动画模式预览。

**已有 Group 骨架** 可以直接使用现有的动画、IK 和物理组。保持网格在 Armature 外，使用不同的组名。开启 **工具 → Lattice：开始 / 停止预览** 查看变形。权重保存在 `lattice.skins`，按网格 UUID、顶点键、Group UUID 索引。改名不影响绑定。要把网格转入 Armature，先清除原有 Group 权重。

## QJ 模型教学与游戏对照

私有模型不入库。准备、录像与检查使用 `test/qj-*.cjs`，默认输出到忽略的 `build/reports/qj-demo/`，详见 [QJ 复现步骤](doc/qj-demo.md)。交付包含配置后的 bbmodel、中文字幕配音视频、资源包与实际客户端报告。结合杆调速位置作为主动输入保留；示例将原有公式采样成原生数值轨道，游戏不需要计算编辑器的 Molang 公式。

## 保存后自动同步

桌面版插件默认在 `127.0.0.1:48721` 启动本机同步服务，由单人本地世界中的游戏客户端主动连接（不写 home 目录登记文件，也不在游戏侧开监听端口）。在 `LATTICE` 侧栏的“同步设置”页签中可修改端口并看到对应可复制命令；端口被占用时不会自动递增，按界面提示改端口后执行 `/lattice_models live start <端口>`。网页版仍可使用编辑与视口预览，自动同步需要 Blockbench 桌面版本地文件权限。旧版“选择资源包目录 + 手动资源 ID”的同步入口已移除，统一使用下方按工程文件名自动连接的模式。

1. 在单人本地世界（未开启“对局域网开放”，允许命令）中执行 `/lattice_models live start`（默认端口 `48721`；自定义端口为可选位置参数，例如 `/lattice_models live start 48800`）。客户端创建并挂载当前游戏目录下的 `resourcepacks/lattice_live`，随后连接 Blockbench 本机服务。
2. 打开 Blockbench 桌面版并进入 `LATTICE` 侧栏，切到“同步设置”页签；“保存后同步到游戏”区域会列出已连接的游戏客户端与当前工程。多客户端时可点“设为活动”选择唯一写入目标；切换后旧客户端会显示断开提示，非活动客户端不接收写入。
3. 当前工程一行显示显示名、保存路径/父目录、映射资源 ID 与预览命令名（例如 `lattice_live:models/dfh2_cab.bbmodel` / `/lattice_preview place dfh2_cab`）、冲突提示、`立即同步` 按钮与 `开启自动同步` 复选框。工程名会按文件名规范化；含中文或非法字符时使用确定性兜底 `model_<sha1 前 6 位>`；不同工程映射到同一资源名时会标红拒绝同步，请重命名其中一个工程文件。
4. “立即同步”只读取已保存到磁盘的 `.bbmodel` 内容，不自动保存未保存修改；未保存或资源冲突时会显示错误且不写入。勾选“开启自动同步”只在该工程成功保存后触发一次同步，默认关闭且**不持久化**：关闭/重开工程或重启 Blockbench 后回到“未同步”、自动同步关闭，需要重新操作。
5. 状态小字固定为 `同步中 / 已同步 / 自动同步中 / 已自动同步 / 未同步`。同步只写入当前活动连接上报并校验过的 `resourcepacks/lattice_live` 目录，原子替换模型文件、更新扫描清单 `model_proxy.json`，最后写发布标记 `.lattice-sync.json`。游戏安静 350 ms 后自动执行资源重载；连续保存会合并，在途重载不会重入。
6. 游戏内用 `/lattice_models live status` 查看状态，`/lattice_models live stop` 关闭监听与连接。重启游戏或插件后需重新连接/重新勾选自动同步。当前使用完整资源重载，重载期间会出现游戏加载界面。

## JSON 兼容

新 lib IK 的最小配置已加入现有 IK 侧栏：从“添加”工具栏点击“添加 IK 链”，选择六个连续关节的 base 与独立 tip，目标可为任意层级的空 Group，目标留空时创建空 Group；分别设置各行 role、HINGE 轴、正交 reference_direction、轴框架、角度限位、TCP offset、六维 mask、两项权重与完整 DLS 参数，点击“校验并应用 lib IK”后保存/导出 bbmodel。

可打开 [六关节示例](examples/ik-six-hinge.bbmodel) 检查格式；示例包含旋转父级和非零 TCP，未验证其目标可达性。目标直接使用原生 Group 移动/旋转工具，静态编辑姿态定义 BIND 零位；不提供动画姿态重新标定零位或六维 DLS 视窗预览。

Group 的已注册对象属性 lattice_bone 保存 ik_role，资产保存在 Project.lattice_metadata.ik.asset；导出生成 lattice.ik 的 asset 与 role_bindings（role → Group UUID），不写进旧 components.ik。打开时 UUID 必须精确匹配，失联须在侧栏显式重绑；role/骨骼名重复、链不连续、限位反转、轴未归一化或不正交均阻止导出。目标必须是任意层级的空 Group（无子骨或子对象）。链的 target 来源骨若落在另一条链的驱动骨子树内，则形成链依赖：依赖图不得成环，且 asset.chains 数组顺序必须是拓扑序（被依赖的链排在前面）。A 阶段仅允许六个 HINGE / BIND、lattice:dls、KEEP_LAST_VALID / COMPOSE，暂拒同模型混用 legacy IK。

bbmodel 同时保存 unhandled_root_fields.lattice 同源备份，打开时优先读取根字段、缺根时使用备份；卸载插件后的普通保存可保留这份备份，但不保证无插件编辑后的关联仍有效。游戏运行需要 Lattice 的新 IK reader/runtime 接线，本插件的纯逻辑测试不能代替游戏验收。

插件采用增量格式，只在宿主编解码器生成的 JSON 中附加 `lattice`：bbmodel 与 Java 模型放在根对象，Bedrock 放在对应的 `minecraft:geometry[]` 对象。原来的 `elements`、`bones`、`textures`、`groups` 和其他字段不替换、不删除；不带扩展的模型继续走既有加载流程。Java 原生无骨架，额外骨骼和元素索引绑定全部放在扩展里。

格式、单位和默认值见 [Lattice 组件参考](https://github.com/LatticeTeam/Lattice/blob/master/doc/guides/mc-model-components.md)，Java / Bedrock 示例与 JSON Schema 位于 [Lattice examples/model-components](https://github.com/LatticeTeam/Lattice-Demos/tree/main/examples/model-components)。保留原生结构使普通读取器仍可读取静态几何；IK/物理/发射行为需要理解扩展的读取器。对会拒绝未知键的严格格式校验器，须另外验证其兼容性，不能从 JSON 合法推断其运行时接受。

## 当前预览范围

光源随 Locator 和父骨骼运动，数据作为可选 `lattice.lights` 导出；bbmodel、Java 和 Bedrock 均保留原生几何。游戏加载后自动绑定模型附着点，跟随动画，并在卸载或销毁实例时移除。类型支持 `point`、`area`、`volumetric` 和 `spot`（聚光灯零旋转朝局部 +Z，`inner_angle` / `outer_angle` 为内外半角，默认 15° / 25°，要求 0 ≤ 内半角 ≤ 外半角、0 < 外半角 < 90°；`shadows: false` 可关闭聚光阴影，默认开启）。勾选色温时，色温覆盖 HEX 颜色；关闭色温后恢复保存的颜色。编辑器视口对任何光源始终绘制橙色纯线框影响范围（点/体积：影响球三正交圆；面光：矩形棱柱；聚光：外圈圆 + 汇聚射线与内半角圈，纯线条无面）；“开始/停止预览”额外用简化线框和 Three.js 灯光表示朝向、锥角与范围，不模拟游戏内的真实阴影和体积散射。

编辑器预览用颜色标记、面板/介质轮廓和 Three.js 点光展示摆放，不复刻游戏的矩形积分、体积散射或阴影。最终照明使用 Lattice 的资源 shader；色温预览与游戏采用相同近似拟合。

编辑器 IK 使用 CCD；游戏转换为已有 SkeletonDynamics 求解结构。物理视窗提供弹簧次级骨骼与刚体轮廓，便于调弹性/阻尼/重力，不模拟游戏原生刚体碰撞。`stiffness` 和每骨骼 `gravity` 是编辑器预览参数；游戏物理环境的重力由现有物理场景设置。粒子纹理 ID 会保存，编辑器先用着色圆点表示粒子。粒子源的游戏自动播放已接入模型实例生命周期，使用现有世界 billboard 管线。

游戏的 bbmodel、Java 和 Bedrock 加载器已读取 IK/刚体/粒子扩展；粒子源随模型实例创建、后端挂载、资源重载和实例销毁自动启动或清理。手动 F3+T 和上面的保存自动同步均沿用这条生命周期。

## 验证

纯逻辑测试只需要 Node.js 20 或更高版本：

```sh
npm test
```

Agent 开发时可使用浏览器工作流工具，一条命令准备/启动本地网页 Blockbench、加载当前工作区插件并用 Playwright 驱动真实 UI（详见 [doc/agent-browser.md](doc/agent-browser.md)）：

```sh
node tools/agent-browser.cjs run tools/examples/lattice-panel-smoke.cjs
# 或
npm run agent:browser:example
```

首次运行需要 `git` 与网络：工具会默认浅克隆官方 Blockbench 仓库（`https://github.com/JannisX11/blockbench.git`，默认 tag `v5.2.4`）到 `build/agent-browser/blockbench-src`，再缓存构建到 `build/agent-browser/blockbench-web`（均已在 `.gitignore` 中忽略）。可用 `BLOCKBENCH_REPO_URL` / `--repo`、`BLOCKBENCH_REF` / `BLOCKBENCH_VERSION` / `--ref` 覆盖镜像或版本，或用 `BLOCKBENCH_SRC` / `--source` 指定已有本地源码、`BLOCKBENCH_WEB_DIR` 指定已构建 web 目录；也可以用 `npm run agent:browser:serve` 启动常驻服务，再用 `BLOCKBENCH_URL=http://127.0.0.1:8794` 跑下面已有的宿主测试，结束后 `npm run agent:browser:stop`。工具单元测试为 `npm run test:agent-browser`。

真实宿主测试使用官方 Blockbench 的本地网页构建，以及测试环境提供的 Playwright：

```sh
BLOCKBENCH_URL=http://127.0.0.1:8794 \
NODE_PATH=/path/to/playwright/node_modules \
npm run test:host
```

蒙皮宿主测试覆盖原生 Armature 和 Group、顶点选择、撤销重做、动画变形、保存重开及卸载清理。输出的两个工程和编辑界面截图在 `build/reports/skin/`。

```sh
BLOCKBENCH_URL=http://127.0.0.1:8794 NODE_PATH=/path/to/playwright/node_modules npm run test:skin
```

光源放置、调色、原生移动 Undo/Redo、复制、bbmodel 往返及预览清理：

```sh
BLOCKBENCH_URL=http://127.0.0.1:8794 NODE_PATH=/path/to/playwright/node_modules npm run test:lights
```

截图、导出工程与报告默认写入 `build/reports/lights/`。

录制与真实鼠标测试（用户模型不入库）：

```sh
LATTICE_PRIVATE_MODELS=/path/to/private/models \
NODE_PATH=/path/to/playwright/node_modules \
npm run test:config
```

需要 Chrome、Playwright 和 PATH 中的 FFmpeg；省略 `LATTICE_PRIVATE_MODELS` 使用仓库演示模型。`LATTICE_CONFIG_OUTPUT` 可指定输出目录。

`CHROME_PATH` 可指定 Chrome 可执行文件，`LATTICE_SMOKE_OUTPUT` 指定截图/导出目录。测试检查三种真实 codec 只添加命名空间字段、IK 收敛、Java 临时骨架恢复、物理/粒子画面、常驻面板、调色板、保存回调（网页宿主使用测试文件系统适配器）、往返、Undo、跨项目隔离及卸载清理。纯 JVM 任务为 `:modules:modelling:modelUnitTest`，目标类 `*ModelComponent*Test`、`*LiveModelSyncStateTest` 与 `*ModelEmitterLifecycleTest`。

游戏侧消费者和自动重载 smoke 仍由 [Lattice](https://github.com/LatticeTeam/Lattice) 维护。在 Lattice checkout 中使用隔离游戏目录与测试世界运行 `scripts/run-headless-client.sh -PlatticeClientDirectory=/path/to/isolated/game -PlatticeQuickPlayWorld=world -PlatticeTestModelEmitters=true -PlatticeTestModelLiveSync=true`；结果写入游戏目录 `debug/model-emitters/report.json`，验证自动重载、旧实例释放及最终粒子像素。

## License

This extracted repository does not yet declare a license. The `LICENSE.txt` in
Lattice applies only to the NeoForged MDK template files and does not
license this plugin.
