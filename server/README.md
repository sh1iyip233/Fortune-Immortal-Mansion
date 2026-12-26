# 造化仙府 多账号本地服务端

微信小游戏《造化仙府》（Cocos Creator + protobuf + 自定义 XOR 分帧）的本地多账号服务端（Node.js）。默认使用 clean 新号模式：新账号从官方初始物品/建筑重新走完原版引导与主线流程；设置 `ZH_SANDBOX_MODE=1` 才恢复旧的单人沙盒初始资源。

## 能做什么

- 完整复刻客户端的**网络协议**：protobuf 编解码、XOR 混淆分帧、大小端、消息 ID 注册表。
- 实现完整**登录握手**：`CSServerListLS → SCServerListResp → CSLogin → SCLoginResp + SCLoginComplete`，以及断线重连 `CSReLogin`、心跳 `CSPing → SCPong`、登出 `CSLogoff`。
- **多账号与 Token 鉴权**：HTTP API `/api/auth/register`、`/api/auth/login`、`/api/auth/me`、`/api/auth/logout`；WebSocket 首包 `CSServerListLS` 携带 `Token` 校验账号，随后按 `saveKey = u_<uid>_s_<sid>` 隔离存档（`data/saves/u_<uid>_s_<sid>.json`）。
- 登录后主动推送玩家数据：建筑列表、物品列表、任务列表、邮件列表、世界信息、活动大厅、法宝/弟子数据。
- 已实现**可持久化的核心玩法数据与操作**：
  - **货币/物品**：灵石、灵木、兽骨、云铁、灵玉、抽卡券等；`CSUseItemReq` / `CSUseItemBatchReq` 消耗并回推物品列表；背包保底放入可用道具。
  - **建筑**：初始三栋（1001/2001/75001）；初始化、信息、收取产出（按离线时长累积，5 分钟一档、上限 8 小时）、点击奖励、上阵精灵、刷新。**定时升级**：`CSBuildingLevelUpV2(Instant=false)` 按配置 `time` 设置 `UpgradeEndTime`（升级中 Level 保持旧值），倒计时结束后客户端发 `CSSpiritBuildingExpand` 才真正升级并发放 `level_up_reward`/`module`；`CSBuildingLevelUpV2(Instant=true)` 按 `quick_cost/quick_time` 扣灵玉立即完成；`CSBuildingSpeedUpV2` 支持灵玉与 `speedup_map_id_time` 加速道具（`CostItems`）缩短/完成升级。
  - **任务**：第 101 章主线任务 + 每日任务（官方每日任务 ID：1201/1204/1216/1206/1219）；任务列表、主线领奖、每日领奖；每日任务按日期自动重置。奖励严格按 `task_tbtask.reward` 发放；章节领奖 `CSTaskGetChapterRewardReq` 按 `task_tbtaskchapter` 校验并推进章节（回包含 `ChapterId/Tasks/CurChapterId`，不再空包）。
  - **邮件**：同时实现旧版 `CSMailListReq` 与现行邮件面板使用的 **NX 邮件频道**（`CSMailNxQueryChannel`、`CSMailNxQueryMailReq`、`CSMailNxChangeStatus`、收藏/查询收藏）。系统/公告/战报三个频道都有真实邮件；领取会真正加物品并持久化，`ContentArgs` 使用合法 JSON，邮件列表可正常渲染。
  - **坊市/商店**：读取官方 `fangshi` 配置，登录推送 13 个商店及商品；购买扣货币发货、刷新重置限购。
  - **充值 / 支付 / 首充**：读取官方 `common_gift_tbcommongift` / `common_gift_tbfirstcharge` / `channel_pay_info_tbchannelpayinfo`：
    - `CSGMRecharge` 按 `CommodityId`（礼包 ID）或 `GoodsID`（`buy_type_param`）模拟支付成功，按 `rewards` 发奖并回推 `SCGMRecharge`、`SCRechargeResp`、`SCRechargeCounter`、`SCGetFirstRechargeStatus`；
    - `CSGetRechargeCounter` / 登录推送 `SCRechargeCounter` 返回 `History/Daily/Weekly/Monthly/Activity` 五套计数，按日/周/月自动重置，礼包限购（`buy_limit` 0~5）按对应周期校验并持久化；
    - `CSGetFirstRechargeStatus` / `CSGetFirstRechargeReward` 管理首充状态与额外奖励（`extra_rewards1/2`、月卡、战令），重复领取会被拒绝；
    - 代金券礼包（`buy_type=0,is_voucher=1`）按 `constant.voucher_item/voucher_number` 真实扣代金券并计入充值计数；免费礼包仍走 `gift_bought` 限购；
    - `CSGetRecentRechargeOrderReq` / `CSRemoveRecentRechargeOrderReq` 返回并清理本地模拟订单。
  - **精灵**：主角精灵 81000；查询、升级（等级决定角色境界显示）、抽卡（V2/V3，消耗灵玉发奖）。
  - **精灵装备**：4 件初始装备；列表（`Gears` / `GearList`）、穿脱、强化、锻造升星、按配置打造，均持久化。
  - **法宝**：初始法宝；登录推送 `SCArtifactQuery`，支持初始化与升星。
  - **宠物**：初始宠物；信息查询、升级、突破、洗练、契约，均持久化。
  - **弟子**：官方 `auto_type` 弟子物品自动转化为拥有弟子（林铁玄/百灵等），`SCApprenticeInfo` 补齐 `Realm`(TbDiscipleJingjie)、`Attrs`、`DeathTime` 等字段；支持加经验、境界突破、批量派遣（`CSApprenticeBatchDispatchReq`）。
  - **灵根试炼（灵根碑 8001）**：首次建成 8001 后候补池 `BuildingApprentices` 立即产生首批 2 名候选弟子（`disciple_queue_volume=2`）；`CSApprenticeRecruitReq` 招募入职、`CSApprenticeDismissReq`/`CSApprenticeBatchDismissReq` 拒绝，均推送增量 `SCApprenticeUpdate`（`BuildingApprentices` 只带本次新增候选）并计入任务 30014“招募或拒绝弟子”次数。招募/拒绝不会即时回填：候补池清空后按 `disciple_refresh_cycle` 冷却与每日刷新计数，到期后由 `CSQueryBuildingApprenticeReq` 生成下一批；`BuildingLastCreateTime` 下发下一批到达的绝对毫秒时间戳，供客户端显示倒计时。
  - **仙友唤灵与养成**：`CSFairyLotteryV2`/`CSFairyLotteryV3` 从 `character_tbfairy` 奖池真实抽取仙友（重复转碎片），`SCFairyQuery` 下发 `BattleSkillIds/BattleSkillLvs`、`Attrs`；`CSFairyLevelUp` 按 `character_tbfairylevel` 扣除修为 80001 升级。
  - **PVE 讨伐战斗**：`CSBattleStageStartReq` 构造完整 `BattleStructV2`（我方出阵仙友含 BattleSkillIds/Attrs、怪物组/场景来自 `barrier_tbbarrier`），客户端本地战斗后 `CSFightCheckReq` 结算，服务端回 `SCFightResultRespV2` + `SCBattleStagePassResp`、推进 `battle.stage/pass` 并按 `barrier.rewards` 发奖（含修为 80001），任务 6001 随之推进。
  - **PVE 探索与跨服战争**：`lib/pve_*.js` 模块（`pve_handlers.js` 聚合挂载到 `explicit`）补齐登天塔（`CSClimbing*`、战报/章节奖励）、秘境迷宫（`CSSMaze*`、`CSMazeTask*`、`CSMazeResetChapter`）、心魔清理、虚天（探索/队伍/战斗/排行/日志/布阵/体力）、天南行纪（格子/完成/追赶/任务/历史）、精卫/流星/冥霄（`CS*Jingwei*`、`CSMeteo*`、`CSMingXiao*`）、世界 Boss 扩展（金 Boss/GVE/HD/扫荡）、荒原战争/跨服战场/区域战争（`CSRegionWar*`、`CSBarrenZoneWar*`、`CSBattleField*`）、宗门灵气（`CSZongMenLingQi*`）与自动挂机/自动讨伐（`CSAutoHunting*`、`CSAutoSearchKillReq`）；状态落档在角色存档 `s.pve.*`，排行/仙门数据按本机真实多账号存档聚合。
  - **聊天（本地 IM 服务器）**：服务端在 `ws://<host>:5300/chat/` 复刻客户端内置聊天 SDK 的 NetMsg 协议（`lib/im_proto_module.js` 为客户端 ChatPB 协议定义，`lib/chat.js` 为聊天服务）：
    - 登录下发 `ChatAppId=1`、`ChatBaseUrl`（随访问 Host 自动生成，可用 `ZH_CHAT_URL` 覆盖）与一次性 `ChatToken`；连接时校验 token 与 roleId，非法连接以 4001 关闭；
    - 连接成功即推送 `LoginResultPush` 与 `InitPush`（世界频道 `C{appId}_serverId_{serverId}`；加入仙门后自动带仙门频道与公告频道），支持 `ConfigReq/ConfigRet`、`JoinChannelReq/ExitChannelReq`、`WSPingReq`、`TextCheckReq`、`UserInfoReq`、`UserChannelSettingReq`、Emoji/设置/已读等初始化请求；
    - `SendMessageReq` 服务端权威生成 `messageId/serverTime` 并回 `SendMessageRet`，向同频道其他在线客户端广播 `NewMessagePush`（私聊频道 `P{appId}_{a}_{b}` 直达双方，发送者不收到回声）；`BatchSendMessageReq` 支持批量/群发；
    - 历史消息：`HistoryMsgIdReq` 返回频道最近消息 ID，`HistoryMsgReq` 返回消息与 `userMap/sendUserMap`；消息按频道落盘 `server/data/chat.json`（每频道最多 200 条）；
    - 游戏协议 `CSSendChatMessageReq` 改为真实落档并桥接到 IM 频道广播（不再只是空回执）。
  - **角色**：改名、性别切换，变更后推送 `SCRoleInfoUpdate`；个人资料 `CSPersonalInfoReq`。
  - **道侣 / 双修 / 离婚（跨账号）**：读取官方 `shuangxiu_tbshuangxiu*` 配置并跨存档操作另一真实角色：
    - 邀请 `CSInviteToBeCoupleReq` / 分享邀请 `CSInviteToBeCoupleFromShareReq` → 对方 `IntivedList/ShareIntivedList`；同意 `CSAgreeToBeCoupleReq`、拒绝 `CSRejectToBeCoupleReq`、取消 `CSCancelCoupleInvitationReq`（返还 `shuangxiu_refresh_item`）；
    - `CSQueryCoupleInfoReq` 返回双方 `RoleSimpleStruct`、在线状态、位置、亲密度、邀请/礼物记录与离婚状态；
    - 送礼 `CSSendGiftToCoupleReq` 真实扣背包并把物品发给道侣、同步亲密度与 `GiftRecords`；互助 `CSCoupleAddMutualAidReq` / `CSHelpCoupleReduceTimeReq` 实际缩短对方建造 `UpgradeEndTime`；称号成就 `CSChooseCoupleTitleReq` 按 `shuangxiu_tbshuangxiuachievement` 校验并只发一次；
    - 仙侣鸾驾 `CSStartCoupleFairyBoatReq` / `CSJoinCoupleFairyBoatReq` / `CSChangeCoupleFairyBoatReq` 持久化鸾驾与奖励；
    - 离婚 `CSStartToDivorceReq` → `CSAgreeToDivorceReq` / `CSRejectToDivorceReq` 双方状态同步并累计 `DivorceCount`。
  - **社交点赞**：`CSSocialClickLikeReq`（按日限次、跨账号给目标加赞并推送 `SCSocialClickLikeNtf`）、`CSQueryNewSocialClickLikeReq`、`CSQueryRoleSocialLikeResourceDetailReq`、`CSQuerySocialClickLikeActivityInfoReq/RankReq`、`CSQuerySocialClickLikeRecordsReq` 均为真实存档数据；登录后目标存档的 `likeCount` 会被保留。
  - **交易/社交扩展**：`lib/social_*.js` 模块（`social_handlers.js` 聚合挂载）补齐拍卖行 `CSBid*`（挂单/查询/购买/取消，跨账号结算）、物品交换 `CSItemExchange*`（按 `compensate_tbexchange` 配方兑换）、红包 `CSRedPacketSimpleListReq`/`CSRedPacketInfoReq`/`CSRecvRedPacketReq`/`CSRedPacketRecvUpdateReq`、师徒全套（申请/撤回/审批/主页信息/灌顶/传承装备/任务奖励/师门设置/坐标/出师）、通用排行榜与高光（`CSLeaderboard*`、`CSFightRankListReq`、`CSHighLight*`、`CSRoleHighLight`）、分享/阅读分享/礼包码、订阅/问卷/特权卡/每日 VIP，以及邮件扩展（Mail2 查询 ID/内容/已读/删除/领附件、旧邮件已读/删除/领附件、客户端标记、NX 分享/他人邮件/战报查询与公告投票）；共享数据落盘在 `world_state.json` 的 `bid`/`redPackets`/`shareActions`，其余落档在各角色存档 `s.itemExchange`/`s.shitu`/`s.highlight`/`s.share`/`s.subscribe`/`s.survey`/`s.privilege`/`s.vip`/`s.mails`。
  - **帮派**：创建帮派（玩家为盟主）、帮派主信息/成员/列表查询、申请加入与一键加入，入盟状态持久化。仙门大厅等级/材料/捐献次数、仙盟科技（节点等级与进度按 `guild_tech_*` 配置推进）、每日宝箱、仙盟日志均为真实存档数据。
  - **战斗关卡**：开启关卡、关卡信息、通关（推进下一关并发奖励）；离线战斗奖励按离线时长结算（上限 12 小时）。
  - **竞技场**：本地机器人对手、排行信息、挑战结算（积分变化并持久化）。
  - **原版斗法台（SLG 竞技场）**：`CSGVGDouFaListReq` 按客户端语义返回**毫秒**时间窗（`PrepareSeconds/PkBeginSeconds/ShowBeginSeconds/EndSeconds`），并补齐 `Info`（MaxRank/TodayBattleCnt/BattleCntBuffer/RewardAchievementId 等）与 `SelfRank`，`CSGVGDouFaRankReq` 支持分页（每页 100）；默认存档包含斗法台建筑 16001，满足 `unlock_tbsystemunlock 1106` 的解锁条件，原版 `SLGArenaMainPop` 可正常打开。
  - **竞技场挑战闭环**：`CSGetGVGDouFaDefendListReq`（3 名真实战力的本地对手）、`CSGVGDouFaGetBattlePreviewReq`（双方 `BattleRoleStructV2`，含玩家弟子队伍）、`CSGVGDouFaAttackReq`（服务端权威结算，同时回 `SCGVGDouFaAttackEndResp`：胜负/积分/排名/`SCFightResultRespV2`）、战报入库与 `CSGetGVGDouFaBattleRecordReq`、每日宝箱 `CSGVGDouFaGetStageRewardReq`（`gvg_doufa_stage_reward_*`）、成就 `CSGVGDouFaAchievementRewardReq`、买次数 `CSGVGDouFaBuyBattleCntReq`、点赞、3v3 复仇列表。积分/排名/战报/已领宝箱均持久化。
  > 单机服没有录播帧，`SCFightResultRespV2.Version` 为空，客户端会直接展示结算面板（而不是播放空录播）。
  - **矿洞**：`CSMineOpenReq` 返回 720 格真实矿洞（`mine_*` 配置驱动的槽位/矿脉/宝箱/房间），铁镐 900s 恢复 1 点、上限 60（`mine_tbmineconstant`），支持挖掘（铁镐/电钻/炸弹）、拾取与每日免费领取，全部落档。
  - **塔防**：通关进度查询、弟子派驻（查询/设置并持久化）。`SCQueryTDPassedBattleIdResp.BattleId` 只包含真实关卡 ID（20001~20017），不再用占位值 1。`CSCommonEventUpdateBattlePassTimeReq` 已实现：`EventId` 传塔防关卡 id（或 general_event id）即可**真结算**——首次通关写 `td.passed`、按 `tower_defense_tbtdstage.reward` 发奖、回 `Pass=true`（解除客户端延迟胜利面板）并回推 `SCQueryTDPassedBattleIdResp`。`CSTDChangeApprenticeStatusReq` 也已实现（死亡/瓶颈真实结算）。
  - **世界地图（出城）**：`CSEnterMapReq` 返回真实 `WorldInfo` 与出生坐标，并按官方 `slg_res_tbslgres` / `slg_res_tbslgmonster` 配置在角色城池周围生成资源点与妖兽点，通过 `SCNotifySceneMessages` 分批推送；支持 `CSMapSearch`、`CSMapPlayerMove`、`CSWatchMapReq`、`CSQueryArmyProgressInfoReq`、地图书签查询。客户端可进入雪原地图、看到并选中资源/妖兽节点。
  - **世界地图行军 / 采集 / 战斗结算**（服务端权威，完整生命周期）：
    - 出征消耗 20 点行军体力（`slg_initial_move_single`，道具 15），体力按 `slg_energy_rise` 自动恢复、上限 `slg_energy_max`，并支持 `CSClaimSlgFreeEnergyReq` 领取每日 12:00 / 18:00 的免费体力；单机沙盒下存档重启时体力低于 40 会补到 200，避免软锁。
    - 行军时间按坐标距离与移动速度计算（`CSSlgGetArmyTimeCostReq` / `CSArmyGoToBattlePreviewReq` 返回真实时间、战力与采集速度），客户端行军弹窗的到达时间与服务器一致。
    - 状态机：`SETOUT`（行军）→ 资源点 `EXPLOITING`（采集，按采集速度累积到携带上限）或妖兽点 `BATTLE`（按玩家真实战力与妖兽战力结算胜负）→ `RETURN`（携带战利品回城）→ 回城入库。
    - 采集：按官方资源表 `resReserves` 生成储量与 `resType` 对应道具，采集完成扣除节点储量、推送 `SCMapNodeUpdate`；资源点耗尽后消失并按 `resourceRespawnMs` 重生。
    - 战斗：胜利发放官方 `reward` 配置并让妖兽点消失、按 `monsterRespawnMs` 重生；失败削弱妖兽战力（可再次挑战），部队返回。
    - 全程推送 `MapArmyUpdate` / `MapRouteUpdate`（地图上行军队伍与路线）、`SCArmyProgressUpdate`（部队列表进度）、`SCMapArmyBattleResultNtf`、`SCMapNodeUpdate` / `SCMapNodeDisappear`、`SCArmyProgressDelete`、`SCItemListResp`，重进地图会恢复在途部队。
    - `CSArmyReturn` / `CSArmyRecallReq` 可召回（采集中途召回按已采数量结算），`CSArmySpeedUpReq` / `CSArmySpeedup` 可加速当前阶段，`CSArmyInfoListReq` 返回在途与空闲队列状态。
    - 服务端每秒 tick 推进结算（针对当前已连接且已登录的存档），即使没有请求在途也会完成到达、采集、返程与重生；离线期间在下次请求/登录时按时间补算。
  - **成长任务**：内存档迁移会补入官方主线/支线任务（task_system 2/3，如 20501-20505、300001、303001/303002），成长任务页签显示并可领取。
  - **世界地图多人/联盟交互（跨存档共享，`data/world_state.json`）**：
    - **集结（Rally）**：`CSArmyGoToBattleReq` 携带 `RallyParams`（`LeaderArmyId=0` 创建、>0 加入）或 `CSArmySetout` 带 `RallyId` 时，服务端写入共享集结军队并记录成员到达时间；`CSQueryGuildRallyInfosReq` / `CSQueryGuildRallyDetailReq` / `CSBatchQueryGuildRallyDetailReq` 返回真实的 `PbSlgRallySimpleInfo` 与 `PbSlgGuildRallyInfo`（成员行军进度来自各角色存档）；`CSMapNewRallySearch` 按距离找最近可加入集结；`CSSlgRallyHelpSpeedUpReq` 真实缩短到达时间并推送 `SCQueryGuildRallyInfoChangeNtf`；`CSSlgRallyForceCancelReq` / `CSForceKickReq` 取消/踢出并向成员推送提示；收藏角色 `CSSlgRallyFavoriteRoleReq` / `CSQuerySlgRallyFavoriteRolesReq` 持久化；`CSSlgJoinRallyInfoReq` 返回各类型集结人数。
    - **增援 / 驻防（City Assist）**：`CSArmyGoToBattleReq` 传入目标 `RoleId` 会派兵增援/驻防对方城池（跨账号共享 `assist` 列表）；`CSQueryRoleCityAssistInfoReq` 展示驻防部队（`MapArmyProgress`）、`CSSlgRoleCityAssistKickReq` 遣返、`CSSlgQueryRoleCitySoldiersReq` 查询城防兵力、`CSSlgUseRoleCityShieldReq` 消耗护盾道具延长城池保护。
    - **仙门互助**：`CSGuildAddMutualAidBuildingReq` / `CSGuildHelpPublishReq` 发布建筑求助并推送 `SCNotifyGuildMutualAidBuildingList`，`CSGuildHelpOtherReduceTimeReq` 帮同门缩短正在升级的建筑时间（每日计数落档），`CSGuildGetMutualAidBuildingListReq/ListReq`、`CSGuildAddMutualAidHealingReq`、`CSGongFaAddMutualAidBuildingReq` 均有真实响应与加速效果。
    - **GVG 任务 / 挖掘**：`CSGvgTaskList` 按 `gvg_task_tbgvgtaskgroup/maintask` 返回任务，`CSGvgTaskTakeAward` 按 `gvg_task_tbgvgtaskreward` / `task_tbtask` 发奖并累计积分道具 `149`，`CSGvgTaskTakeScoreAward` / `CSGetGvgTaskScoreTaskRewardReq` 按 `gvg_task_tbgvgactivityreward` 校验积分领奖；`CSGvgQueryDigValidReq` / `CSGvgQueryDigRewardInfoReq` / `CSGvgDigGainRewardReq` 提供可领取一次的挖掘点奖励。
  - **跨服 GVG / 王座 / 赛季地图**：跨服数据由本机 server 1 与 server 2 的真实存档聚合计算（共享 `world_state.json`）：
    - **跨服王座**：`CSCrossThroneMatchInfoReq` / `CSCrossThroneServerUnitInfo` / `CSCrossThroneScoreDetailReq` / `CSCrossThroneWeekBattleReq` / `CSCrossThroneWeekBattleRankReq` 返回双方服务器冠军、比分、周战况与真实玩家/仙门榜；`CSSlgQueryThroneInfo(AssignVwid)` / `CSSlgQueryThroneNodeInfo` / `CSSlgCrossThroneQueryBattleSummaryInfo` / `CSSlgCrossThroneScoreRankListReq` / `CSSlgCrossThroneRoleScoreRewardTake`（按 `gvg_cross_tbcrosssinglerankreward` 名次发奖，只发一次）/ `CSSlgCrossThroneTakeServerWinReward`（仅胜方服务器领取 `sever_reward`）/ `CSGetThroneNearValidCityPositionReq` 均返回完整结构；
    - **国王与任命**：`CSSlgQueryThroneKingManagerInfo` 返回占城仙门、公告、在任官员与自动审批；`CSSlgThroneKingApplyOfficeId` / `QueryApplyList` / `ApproveApply` / `RefuseApply` / `SetOfficeId` / `CancelOfficeId` / `CancelPendingOfficeRoleId` / `SetNotice` / `SetAutoApprove` / `SetAutoOfficeTime` / `CancelAutoOffice` / `QueryAutoList` / `QueryRoleCacheList` / `QueryRoleCacheSearch` / `QueryOfficerHistoryList` / `QueryHistroyList` / `SendKingReward` / `QueryKingSendRewardHistory` / `TakeKingReward`（按 `gvg_government_tbgovernmentreward` 发奖）全流程状态化，审批通过会推送 `SCSelfObtainThroneOfficeNtf`；
    - **GVG 世界**：`CSQueryServerGvgWorldMapper`、`CSQuerySlgGvgGuildInfoReq`、`CSQueryGvgRoleCityInfoReq`（真实目标城池位置/战力/仙门）、`CSQueryGvgAttackedAlertInfosReq`、`CSFetchGvGBubbleInfoReq`；
    - **赛季地图 / 道统**：`CSSeasonGroupInfoReq`、`CSSeasonDaoInfoReq`（四大道统归属与道祖）、`CSSeasonDaoSelectInfoReq` / `CSSeasonDaoSelectReq`、`CSSeasonDaoHallInfoReq` / `HallSelectReq` / `HallDailyRewardReq`（每日领奖仅一次）、`CSSeasonDaoLawInfoReq` / `UseLawReq` / `UseHistoryReq`；`CSS2SeasonResExchangeQueryInfoReq` / `StartReq` / `RewardReqV2` / `CancelReq` 按 `season_tbs2seasonresourceexchange` 真实扣源道具并产出目标道具；`CSFinalSeasonPreActInfoReq` / `CSFinalSeasonColdResistInfoReq`、以及赛季队伍 `CSSeasonTeam*`（创建/列表/详情/申请/管理/排行/任务/修改/解散）均落档。
  - **斗法台巅峰赛与竞猜**（`server/lib/cross_peak_arena.js`）：`CSGvgDouFaPeakArenaRegisterReq` / `QueryConfigReq` / `QueryFightInfoReq` / `QueryFightRecordReq` / `QuerySpecialFightRecordReq` / `QueryRewardReq` / `GetRewardReq` / `GetWinServerRewardReq` / `GetSwissRoundRankReq` / `GetStage8RankReq` / `SetBattleCryReq` / `QueryBattleCryV2Req` 覆盖报名、赛程（`gvg_peak_stage*`）、对阵与战报、海选/八强榜、胜场与名次奖励（`peak_stage_reward` / `peak_rank_reward`，仅领一次）及胜利服奖励；`CSPeakArenaQueryGuessInfoReq` / `QueryAllGuessInfoReq` / `BettingReq` / `CancelBettingReq` / `GetGuessRankListReq` 以斗法悬赏令（道具 `131`）押注/取消返还并维护竞猜榜与历史竞猜记录。
  - **赛季转服**（`server/lib/cross_transfer.js`）：`CSSeasonServerTransferMainInfoReq` / `ListForPresidentReq` / `ListNormalReq` / `SetConditionReq` / `DealApplyReq` / `InviteReq` / `AcceptInviteReq` / `RejectInviteReq` / `SendApplyReq` / `CSSeaonServerTransferConfirmReq` 全流程状态化：迁移时间线、各服条件与名额、天尊邀请/审批、普通玩家申请/接受/拒绝、确认时按 `migration_identity_*_cost` 扣道具并标记本期已迁移。
  - **S0 / S2 / 终赛季预演**（`server/lib/cross_season.js`）：`CSS0FreeAscensionReq` / `CSS0AscensionRecordReq` 记录飞升名单与免费迁城坐标并回写仙门 `HasUsedS0FreeAscension`；`CSS2OccupyResAbandonReq` / `CancelAbandonReq` / `ResourceOverviewReq` / `GetNearestResourceZoneReq` / `ResourcePowerActivityReq` / `RankReq` / `RewardReq` / `NoviceExploreInfoReq` 以共享 `s2.occupy` 维护资源田状态、势力值周期（`s2_gvg_resource_tbs2gvgresourcepowerperiod/rank/reward`）与奖励领取；`CSFinalSeasonPreActRankListReq` / `RobBoatRankListReq` / `ScoreBriefListReq` / `ScoreDetailsReq` / `ServerVolReq` / `ServerVolUpdateReq`、冷抗信息与 `CSFinalSeasonColdResistCatchupPillPreviewReq` 全部返回由本机真实存档与 `world_state.json` 聚合的排行/进度/奖励数据。
  - **跨服通信补全**（`server/lib/cross_war.js`）：`CSHdThroneBossGameDataReq`、`CSQueryThroneBossEvilDefendDetailReq`、`CSQueryCapturePointGarrisonDetailReq`、`CSFetchGvGBubbleInfoReq` 返回真实的王座 Boss 邪恶能量层、守军/占领点驻防部队与跨服气泡；Boss 血量/阶段/击杀由 `handlers.tick()` 按时间推进并记录逐帧伤害；跨服战场改为 `world_state.json` 共享报名池与实时匹配，本机多个账号同时报名会进入同一场战斗，单人等待超时后用镜像对手补位并完成结算。
  - **宗门悬赏**：`CSDelegationPersonalInfoReq` / `CSRefreshDelegationReq` 返回 3-4 个官方 GVG 悬赏任务（300101-300104，星级/奖励取自配置）；`CSStartDelegationReq` 接取（Status=1、记录队伍与到期时间），`CSCompleteDelegationReq` 完成并按配置发奖、写战报、移除任务、回推 `SCDelegationPersonalInfoResp` + `SCItemListResp`，刷新/接取/完成/领奖/移除全流程可跑通。
  - **七日签到**：登录推送七日登录活动（官方活动 108，`SevenDaySignInfo.RewardedDayNums` 持久化已领天数）；`CSActivitySevenDaySignTakeReward` 按角色创建日解锁天数、从 `seven_reward_tbsevenreward` 发奖并回推 `SCNotifyActivityInfo` + `SCItemListResp`。活动信息带 `ServerId=1240` 以通过客户端的分服校验。
  - **限时运营活动（配置驱动数值）**：
    - 通用状态：`s.activities[活动ID]` 持久化 `ProgressDict/Rewarded/CommodityIdId` 与活动专属数据，登录与领奖/抽奖后回推 `SCNotifyActivityInfo`；活动礼包购买自动写入 `CommodityIdId`；
    - **基金**（`act_fund_tbfund`/`tbfundreward`）：购买基金礼包后按聚灵阵等级（`progress >= 5..27`）逐档领取，未购买或等级不足会被拒绝；
    - **转盘**（`act_turntable_*`）：`CSTurnTableSpinReq` 扣抽奖道具、按 `possibility_rights` 权重抽奖、累计 `ProgressDict.all` 并支持 `CSTurnTableSwitchReq` 切换奖池与进度档位领奖；
    - **Corona 轮盘**（`act_corona_*`）：免费次数/冷却、消耗道具、奖池库存 `LeftItem`/保底轮次重置、`BigReward` 自选、每日积分档位奖励、抽取历史；
    - **金字塔**（`act_pyramid_*`）：扣道具抽奖、随机升级/降级与 `Results` 结算、自选大奖、历史与进度档位奖励；
    - **灵蛋**（`act_eggs_*`）：选蛋、每日首次免费孵化/后续扣材料、累计积分与 `PbEggsHatchRecord`、开箱与每日积分奖励；
    - **探宝**（`acttanbao_*`）：自选大奖、按 `need_item_num` 递增消耗开箱、概率权重奖励、重置与任务奖励；
    - **钓鱼**（`act_fishing_*`）：地图切换、鱼种权重抽取与图鉴最大重量、图鉴奖励；
    - **累计充值**（`act_totalcharge_*`）：充值按 `score_item` 发放积分、按档位一次性领奖（含 `Tbc2Content` 连续充值档）；
    - **冲榜**：`CSQueryActivityRankList` / `CSQuerySelfActivityRankInfoReq` 合并本服真实账号与本地榜单对手；`CSQueryActivityGrandPrizeInfoReq` 返回真实结构；
    - **战令**：`CSActivityBattlePassBuyCounterReq` 识别已购战令、`CSGetBpActivityRewardReq` 按经验领取免费/付费奖励轨道；
    - **元宝树**（`act_fortune_tree_*`，`activity_*.js` 聚合器）：`CSActMoneyTreeCommitReq` 扣 `cost_item × use_times` 按 `tbtreereward` 权重开树、累计 `DailyScore/DrawItemUsedCnt` 与聚宝盆积分（`CSQeuryJuBaoPenReq` 查询，达到 `hard_pity` 触发 `IsJuBaoPenHit/JuBaoPenReward` 并清空）、每满 `use_times` 次在普通/珍稀树形间切换；`CSActMoneyTreeCheckRewardHistoryReq`/`CSActCheckRewardHistoryReq` 将未读奖励历史置为已读；`CSActTakeMoneyTreeDailyRewardReq` 按 `act_fortune_tree_tbdailyreward` 档位一次性发奖；
    - **赐福/福袋**（`act_ancestor_*`）：`CSActivityCiFuLotteryReq` 校验每日次数/免费次数并扣 `draw_item`，按 `TbAncestorBox.weight` 抽取赐福填入 4 个 `CiFuConfigIds` 槽并概率掉落福袋；`CSActivityCifuBuyCifuReq`/`CSActivityCiFuCancelCiFuReq` 花费赐福币购买或取消槽内赐福；`CSActivityCifuBuyFuDaiReq`/`CSActivityCiFuCancelFuDaiReq` 购买/取消福袋；`CiFuScore` 进度档位走 `CSGetActivityRewardReq`；
    - **活动开箱/造化莲台**（`openbox_tbopenbox`，act_type 61）：`CSActivityOpenBoxRefreshReq` 按参数权重刷新 9 格并校验免费条件（跨天/已开满）或扣刷新道具，`CSActivityOpenBoxOpenReq` 扣开启道具按 `reward_id/random` 开格发奖、累计 `OpenBoxCount/Count/ConfigCount` 与进度档位奖励；
    - **炸弹寻宝**（`act_bomb_*`，act_type 100）：`CSActBombBlockV2Req` 6x6 棋盘点击扣 `cost_item`、按 `tbactbombboxshow` 权重揭晓、命中 `bomb_item` 连锁揭格、36 格结算递增 `FinishedCount` 并自动开新盘，Quick 自动寻格；`CSActBombCombineChestReq` 按 `treasure_combine` 权重合成宝箱；进度档位按 `score_award_group` 领奖；
    - **大富翁**（`monopoly_tbactmonopoly`，act_type 63）：`CSActivityMonopolyRollDiceReq` 支持随机骰与指定点数（分别扣 `cost1`/`cost2`），26 格环形前进、越过起点发 `end_reward`，落在地产/抽奖/随机事件/特殊格分别结算奖励与格子经验 `BlockExp`，累计 `TotalMoved` 领进度档位奖；
    - **宾果**（`bingo_task_*`，act_type 81）：`CSActGetBingoTaskReawrdReq` 校验 `bingo_task` 完成状态并写入任务 Received、发 task 奖励且拒绝重复/未完成；`CSGetActivityRewardReq` 领取连线/灯笼 `reward_id` 时校验所有 `bingo_count` 格子任务均已 Received；
    - **方块探宝**（`act_block_*`，act_type 51）：`CSActivityBlockSetBigRewardReq` 自选大奖、`CSActivityBlockStartReq` 开层、`CSActivityBlockBlockReq` 扣 `cost` 点格（pos=1 大奖、pos≥2 当前层普通奖励）并累计到 `StoreItems`、`CSActivityBlockGetStoreReward1Req` 统一领取、`CSActivityBlockNextLevelReq` 揭示大奖后进入下一层，`CurrentLevel` 用于 `goal` 进度奖励；
    - **云游**：`CSActivityYunYouFinishReq` 显式映射到 `SCActivityYunYouInfoNotify`，落档完成次数与 payload 并安全返回空脚本通知；
    - **仙门灵池/祝福/莲花**（`guild_lingchi_*`、`alliancegift_*`、`reward_tbnewreward`）：新老协议 `CSSpiritPoolInfo*`/`GetExp*`/`Anonymous*`/`GetBlessing*` 返回真实 `g.spiritPoolExp`、赐福列表与莲花 `Lotus`；`CSSendBlessReq` 按池等级掉落奖励生成赐福并增加灵池经验；`CSBlessingTakeNewReq`/`CSBlessingTakeBatchNewReq` 按单/批量领取并移入记录；`CSSpiritPoolGetPayRecordReq` 按付费类型查询记录；`CSBlessingToLotusReq`/`CSBlessingToLotusBatchReq` 将赐福转为莲花计数（`guild_lingchi_chest` 映射），`CSGetLotusReq` 按莲花计数提取道具并校验余额。
  - **活动大厅**：登录推送 `SCNotifyAllActivityInfo`（取自官方 `activity_control_tbactivityopen`，带开放时间），“超值活动”等页签不再空白。
  - **核心养成 / 主线后段**（`server/lib/growth_*.js`，已接入显式派发与登录推送）：
    - 主角成长：`CSRoleRealmUpReq`、`CSRoleLevelUp`、`CSMainRoleEatPillReq`、`CSAppRealmCdSpeedUpReq`、`CSRoleCombat`，按 `newrolev2_tbrolerealm` / `major_tbmajorlevel` / 丹药道具 `func_type` 推进并解锁神通；
    - 弟子养成：`CSApprenticeEatPillReq`、`CSApprenticeEatPillOneKeyReq`、`CSApprenticeBatchRealmUpReq`、`CSApprenticeExtendLifeReq`、`CSApprenticeGetLvUpItemReq`、`CSApprenticeLotteryReq`；
    - 仙途天赋/神通/天书/羁绊：`CSPlayerPath*`（天赋树加点/重置/重选/灵药宴/送丹）、`CSRoleShenTong*`（初始化/升级/装备/卸下）、`CSSutra*` 与 `CSRoleSutra*`（槽位/升级/抽取/经书/碎片合成）、`CSVinculo*`（激活/加经验）；
    - 丹房/炼丹：`CSQueryAlchimiaInfoReq(V2)`、`CSStartAlchimiaReq`、`CSAlchimiaSpeedUpReq`、`CSRecieveAlchimiaRewardReq`、`CSAlchimiaExecReq`、`CSAlchimiaPreviewReq`、`CSCancelAlchimiaReq`、`CSFixAlchimiaReq`、`CSUseFormulationItemReq`；
    - 渡劫：`CSDuJieWorldStartReq`、`CSDuJieFinishedReq`、`CSQuerySelfBuildingDuJieReq`、`CSHelpBuidlingDuJieReq`、`CSGetBuildingDuJieReward`、`CSGuildBuildingDuJieListReq`；
    - 编队/战前布阵/战斗队列：`CSBattleFormation*`（含 SLG/多编队与同步）、`CSFightQueue*`（查询/出击/加速/召回/重算/编辑）、`CSBattlePVPStartReq`、`CSBattleStageSimulateBattleReq`、`CSGetBattleStageChapterRewardReq`、`CSBattleStageGetPassedBattleRewardReq`；
    - 装备与法宝深化：`CSGearEnhanceReq`、`CSGearForgeReq`、`CSGearReforgeReq`、`CSGearLockReq`、`CSFaBao*`（信息/升级/宝石/皮肤精炼与切换）、`CSZhiBao*`（信息/升级/充能/使用/抽取）；
    - 仙友后续养成：`CSFairyTalent*`、`CSFairyWeaponQuery`、`CSInitFairyWeapon`、`CSEnhFairyWeapon`、`CSFairySkillUp`、`CSFairyRealm*`、`CSFairyHonorLvlUpgradeReq`、`CSFairyChangeCampReq`、`CSFairySleepwalk*`、`CSResetFairyReq` 及皮肤/碎片/一键穿脱装备；
    - 宠物与弟子社交：`CSPetSkillUseReq`、`CSPetPatrol*`、`CSPetGuildTreasure*`、`CSPetReplaceRefineReq`、`CSDiscipleLettersReq`、`CSDiscipleReadLetterReq`、`CSDiscipleFriend*`、`CSDiscipleLoyaltyInfoReq`、`CSDiscipleCollection*`、`CSDiscipleHelpsReq` / `CSDiscipleAnswerHelpReq`。
  - **杂项**：`CSUpdateKVStorageReq`（客户端设置持久化）、`CSFightQueueEnergyRecoverReq`（体力随时间恢复）、`CSLatency`、`CSGetRecentRechargeOrderReq`、`CSCPSQueryRewardInfo`、`CSZcdsRewardTake` 等均有明确处理。
- 对其余 `CS*` 请求：按命名规则自动匹配对应的 `SC*` 响应，返回**类型正确的空响应**，避免客户端回调超时；无对应响应的（GM/通知类）记录日志不回复。所有请求/响应写入 `server/logs/requests.jsonl`，可用于核对客户端实际调用面。
- 所有响应逐帧串行发送（等待上一帧刷出）；支持延迟推送（世界地图节点必须等客户端切换场景后才能被接收）。

- **105~109 章主线配套**：宗门威望（`prestige_tbprestige` / `task_tbtaskprestigegroup`，物品 173 自动转威望，`CSPrestigeQueryInfoReq` / `CSPrestigeClaimTaskRewardReq` 推进威望任务组）；战斗弟子训练（`CSTrainSolidersReq` / `CSSpeedUpTrainSolidersReq` / `CSCollectSolidersReq`，按 `soldier_tbsoldier` 扣材料并计时）；堪舆/雷达任务（`CSQueryRadarInfo` / `CSAssignRadarTaskNode` / `CSTakeRadarTaskReward`）；功法（`SCTechnologyListResp` / `CSTechnologyUpgradeReq` / `CSTechnologyUpgradeCompleteReq` / `CSTechnologyUpgradeSpeedReq`，按 `gongfa_*` 消耗与前置校验）；仙友唤灵按 `godlottery_tbpool` 消耗太虚引仙令（道具 70）并每日免费 1 次；`CSFairyStarUp` 按 `character_tbfairystar` 扣碎片升星。

> **覆盖范围与已知限制**
>
> 原版是完整 MMO 后端（2686 条消息）。本单机服务端覆盖的是**单机可见的主循环**：登录、主城、建筑、背包、坊市、任务、邮件、精灵/装备/法宝/宠物/弟子、帮派、竞技场、塔防、关卡、世界地图场景与活动大厅。
>
> 跨服 GVG / 王座 / 赛季地图与世界地图联盟交互已按本机多账号（server 1/2 真实存档聚合）做了服务端权威实现（见上）。斗法台巅峰赛与竞猜、赛季转服、S0 飞升、S2 资源田/势力值/新手探索、终赛季预演、王座 Boss 逐 tick 战斗与守军驻防、跨服战场多账号实时匹配也已补齐服务端状态与响应。仍属简化的部分：真正的远端集群跨服通信仍由本机多账号与共享 `data/world_state.json` 模拟（非真实公网集群）；王座 Boss/守军的表现为服务端时间推进与战报帧，不是完整逐帧技能演算；部分赛季/活动专属战斗（如跨服战场底层逐兵种战斗过程）仍由服务端用战力结算并返回战报，不依赖客户端本地表现，也不会导致连接卡死。


## 目录

```
造化仙府/（项目根目录，可放在任意路径）
├─ proto/
│  ├─ messages.proto        # 从客户端提取的 3354 个消息定义
│  ├─ registry.json         # 消息ID ↔ 消息名（2686 条）
│  └─ extract_report.json
├─ server/
│  ├─ index.js              # WebSocket 服务入口（端口 5300）
│  ├─ lib/framing.js        # 分帧 + XOR
│  ├─ lib/proto.js          # protobuf 加载/编解码
│  ├─ lib/handlers.js       # 请求处理（登录 + 通用回退）
│  ├─ lib/store.js          # JSON 存档
│  ├─ lib/config.js         # 官方配置表读取（坊市等）
│  ├─ test_client.js        # 协议级冒烟测试（登录+核心玩法）
│  ├─ config_tables/        # 官方 4.6.3.0 配置表（830 个 JSON，服务端取值参考）
│  └─ data/saves/           # 每个账号+服一个 JSON 存档
├─ tools/                   # 解包/提取脚本（离线使用）
├─ unpacked/                # 解包出的客户端资源（离线参考）
└─ wxapkg/                  # 原始加密包
```

## 本地替代面板数据（只读）

`node index.js` 同时在本机 `127.0.0.1:5301` 提供 `GET /panels`（需要 `Authorization: Bearer <token>`，按 token 所属账号读取其存档；仅允许 localhost 来源跨域）。当前 web 运行时已改为直接走协议，不再依赖该接口；保留仅用于本地调试。`ZH_PANEL_PORT` 可改端口。

## 配置与自定义目录

服务端配置集中在 `server/config.json`（默认值如下），所有相对路径都相对 `server/` 目录解析，因此项目可以放在任意盘符/路径下运行：

```json
{
  "port": 5300,
  "host": "0.0.0.0",
  "panelPort": 5301,
  "paths": {
    "protoDir": "../proto",
    "protoFile": "../proto/messages.proto",
    "registryFile": "../proto/registry.json",
    "configTablesDir": "./config_tables",
    "dataDir": "./data",
    "savesDir": "",
    "logDir": "./logs"
  }
}
```

- 本地覆盖：新建 `server/config.local.json`（已加入 `.gitignore`），可只写需要改的顶层字段或 `paths` 子字段，会浅合并到默认配置之上。例如把数据存到别处：
  ```json
  { "paths": { "dataDir": "E:/zh-server-data" } }
  ```
- 环境变量（向后兼容，优先级最高）：`ZH_CONFIG`（指定配置文件路径）、`ZH_PORT`、`ZH_HOST`、`ZH_PANEL_PORT`、`ZH_PROTO_DIR`、`ZH_PROTO_PATH`、`ZH_REGISTRY_PATH`、`ZH_CONFIG_TABLES_DIR`、`ZH_DATA_DIR`、`ZH_SAVES_DIR`、`ZH_LOG_DIR`。
- 解析规则（见 `server/lib/paths.js`）：绝对路径直接使用，相对路径相对 `server/` 解析；`protoFile`/`registryFile` 未显式覆盖时，仅设置 `protoDir`/`ZH_PROTO_DIR` 会自动派生 `messages.proto` 与 `registry.json`；`savesDir`/`ZH_SAVES_DIR` 为空时默认 `DATA_DIR/saves`。
- 账号表、会话、角色序号、聊天、世界状态、仙门、礼包码以及 `saves/` 均由 `DATA_DIR` 派生，设置 `ZH_DATA_DIR` 即可整体重定向。

## 运行

```bash
cd server
npm install        # 首次：ws + protobufjs
node index.js      # 启动，监听 ws://0.0.0.0:5300/ws（端口/主机可在 config.json 修改）
```

Windows 也可以双击 `server/start.bat`（已设置 UTF-8 代码页）。

存档在 `server/data/saves/u_<uid>_s_<sid>.json`，账号表在 `server/data/accounts.json`。`node test_client.js` 每次通过 HTTP 注册一个全新测试账号，不影响已有玩家存档。

另开一个终端做自检：

```bash
cd server
node test_client.js
# 期望输出 ALL PROTOCOL REGRESSION CHECKS PASSED
```

## 客户端接入

1. 启动服务端（保持运行）。
2. 打开游戏登录界面，在“服务器地址”输入框填：
   - 本机：`127.0.0.1`（客户端会拼成 `ws://127.0.0.1:5300/ws`）
   - 同局域网手机/其它电脑：填本机内网 IP，如 `192.168.1.10`
   - 也可直接粘贴完整地址 `ws://192.168.1.10:5300/ws`
3. 微信开发者工具需勾选“不校验合法域名、web-view（业务域名）、TLS 版本以及 HTTPS 证书”，否则 `ws://` 会被拦截。
4. 服务端使用 `0.0.0.0` 绑定，Windows 防火墙需放行 5300/TCP。

## 协议要点（复刻自客户端）

- **C→S 帧**：`u16BE msgId | u32BE cSerialId | u32BE secretHash | xor(protobuf)`
- **S→C 帧**：`u16BE msgId | u32BE cSerialId | u32BE sSerialId | u8 compressType | xor(protobuf)`
- **XOR**：种子 = `msgId + cSerialId`，每字节 `seed = ((seed*191231241 + 91102) >> 16) & 32767`，异或 `seed & 0xff`。
- **secretHash**（仅 C→S 携带，服务端不校验也可）：见 `test_client.js` / 客户端 `ProtobufEncodeHandler.SecretHash`。
- `compressType`：0=None，1=Deflate，2=Zlib；本服务端固定 0。
- 一条 WebSocket 二进制消息即一帧，无额外长度前缀。
- 响应按 `cSerialId` 与请求配对（客户端 `mNetHandles`）。

## 扩展某个玩法

在 `server/lib/handlers.js` 的 `explicit` 对象里加：

```js
CSYourReq: function (ctx, body) {
  const s = store.get();
  return [{ name: "SCYourResp", obj: { /* 填充字段 */ } }];
}
```

字段名取自 `proto/messages.proto`。写完后重启服务端即可。

## 自动化测试

- `node test_growth.js`：进程内驱动真实派发表并校验 protobuf 编解码，覆盖主角/弟子成长、仙途天赋、神通/天书/羁绊、丹房炼丹、渡劫、布阵/战斗队列/PVP/模拟战/章节奖励、装备/法宝/至宝、仙友后续养成、宠物扩展与弟子社交全部目标协议（输出 `ALL GROWTH / PROGRESSION CHECKS PASSED`）。
- `node test_pve.js`：进程内驱动真实派发表并校验 protobuf 编解码，覆盖登天塔、秘境迷宫、心魔清理、虚天探索/队伍/排行、天南行纪、精卫/流星/冥霄、世界 Boss 扩展（金 Boss/GVE/HD/扫荡）、荒原战争、跨服战场、区域战争、宗门灵气与自动挂机全部目标协议（输出 `ALL PVE / EXPLORATION / WAR CHECKS PASSED`）。
- `node test_world.js`：三个账号（server 1 x2 + server 2 x1）验证 GVG 任务/挖掘、联盟集结创建/加入/加速/取消、城池增援驻防、仙门互助、跨服王座匹配/榜/战况/国王任命/奖励、赛季道统/S2 交换/赛季队伍（输出 `ALL WORLD / CROSS-SERVER REGRESSION CHECKS PASSED`）。
- `node test_cross.js`：进程内驱动真实派发表并校验 protobuf 编解码，覆盖斗法台巅峰赛与竞猜（报名/赛程/对阵/战报/排行/奖励/战吼/押注/取消/竞猜榜）、赛季转服（主信息/条件/邀请/申请/审批/确认扣道具/自动审批）、S0 飞升、S2 资源田/势力值/新手探索、终赛季预演排行/抢船/得分来源/初始地/冷抗追赶预览，以及王座 Boss 逐 tick 战斗、守军与占领点驻防、跨服战场多账号实时匹配与镜像补位（输出 `ALL CROSS CHECKS PASSED`）。
- `node test_chat.js`：两个账号登录并连接本地聊天服，验证握手、配置、加入频道、发消息、实时广播、历史消息、游戏服聊天桥接与非法 token 拒绝（输出 `ALL CHAT REGRESSION CHECKS PASSED`）。
- `node test_activities.js`：注册全新账号验证转盘、Corona 轮盘、金字塔、灵蛋、探宝、基金、累计充值、冲榜与战令的抽奖扣费/进度/领奖闭环（输出 `ALL ACTIVITY REGRESSION CHECKS PASSED`）。
- `node test_activity_minigames.js`：进程内驱动真实派发表并校验 protobuf 编解码，覆盖元宝树、赐福/福袋、活动开箱、炸弹寻宝、大富翁、宾果、方块探宝、云游与仙门灵池/祝福/莲花全部新增协议，并审计目标协议（含既有世界树捐献/天南/精卫入口）均显式派发且已覆盖（输出 `ALL ACTIVITY MINIGAME CHECKS PASSED`）。
- `node test_social.js`：注册两个账号并登录，验证道侣邀请/同意/送礼/称号/鸾驾/互助/离婚与跨账号社交点赞全流程（输出 `ALL SOCIAL / COUPLE REGRESSION CHECKS PASSED`）。
- `node test_social_ext.js`：进程内驱动真实派发表并校验 protobuf 编解码，覆盖拍卖行、物品交换、红包、师徒全套、通用排行榜/斗法排行/高光、分享/阅读分享/礼包码、订阅/问卷/特权卡/每日 VIP 与邮件扩展全部目标协议（多账号跨存档验证，输出 `ALL TRADE / SOCIAL EXT CHECKS PASSED`）。
- `node test_client.js`：通过 HTTP 注册全新账号（多账号 Token）→ WS `CSServerListLS`/`CSLogin` → clean 初始状态校验 → 任务领奖 → 建筑升级/建造 → 弟子派驻 → 灵根试炼招募/拒绝 → 仙友抽卡 → 讨伐 1-1 战斗结算（校验 BattleSkillIds/Attrs/修为奖励）→ 仙友升级扣修为 → NX 邮件领取 → 仙门创建/主信息/大厅/推荐 → 竞技场对手/排行 → 充值计数/首充/限购/代金券礼包；全部成功时输出 `ALL PROTOCOL REGRESSION CHECKS PASSED`。
- 服务端每个请求/响应都会追加到 `server/logs/requests.jsonl`；`ZH_LOG=0` 可关闭。日志超过 `ZH_LOG_MAX_MB`（默认 32MB）自动轮转到 `requests.jsonl.1`，启动时若发现遗留的超大日志会移到 `logs/archive/`；同一请求每秒只记录前 20 次（之后每 100 次记一条），避免异常轮询把日志刷爆。
- `server/cdp_*.js` 是本地 Edge 无头浏览器调试脚本（打开网页版、截图、读取场景、`cdp_tap.js` 模拟点击），不参与运行。
- 解包/提取工具（离线，仅在需要重新从 wxapkg 生成协议时使用）：
  - `tools/wxapkg_decode.py`：V1MMWX 解密 + 解包（另有内联用法见历史命令）
  - `tools/extract_proto.js`：从 `unpacked/.../main_game/game.js` 提取 `.proto` 与注册表

## 网页版联调（可选）

`web/` 是把客户端搬到浏览器的运行时。已验证：

1. `node index.js` 启动服务端；
2. `python -m http.server 8088 --bind 127.0.0.1 --directory web`；
3. 打开 `http://127.0.0.1:8088/`。

在主界面可复现：邮件面板显示真实邮件并可领取、活动大厅有内容、商店可购买、出城后地图加载雪原与资源/妖兽节点。`web/harness.js` 里有一个引导看门狗：当客户端因缺失引导步骤而留下全屏输入遮罩时，3 秒后自动释放，避免主城无法点击。

## 客户端：去除微信登录依赖

`client_nologin/` 是已打补丁的客户端副本（原 `unpacked/` 未改）：

- 绕过微信 / Tuyoo SDK 登录，改用本地 uid 直登；
- 默认连接 `ws://127.0.0.1:5300/ws`；
- uid 取自登录界面保存的 `~uid`（缺省 123456）。

详见 `client_nologin/README_PATCH.md`。若要重新生成：

```bash
# 在项目根目录执行
rm -rf client_nologin && cp -r unpacked client_nologin
node tools/apply_no_wechat_login.js
```
