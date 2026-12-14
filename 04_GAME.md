# 04_GAME

玩法机制数据与比赛体系分族。


---

# 来源：GAME_MECHANICS.md

# 游戏机制层数据（master.mdb 全库导出，2026-12-14）

`master_jp.mdb` 明文 SQLite 46MB，**644 张表 / 462,960 行**，
全量导出为 JSONL：`out/mdb/<table>.jsonl`（105MB，text_data 单独在 `out/story/`）。

## 一、任务系统

| 表 | 行数 | 关键列 |
|---|---|---|
| mission_data | 8,860 | mission_type, condition_type, condition_value_1..4, condition_num, step_group_id, step_order, item_category/id/num, transition_type, start/end_date |
| story_event_mission | 2,510 | story_event_id + 同套条件列 |
| story_event_mission_top_chara | 116 | 活动任务展示角色 |
| single_mode_story_condition_set | 488 | 剧情解锁条件组 |
| mission_race_equate | 53 | 竞赛任务映射 |

任务结构已可直接实现：`condition_type + condition_value_1..4` 判进度，
`condition_num` 判达标，奖励由 `item_category/item_id/item_num` 给出，
`step_group_id/step_order` 表示多步任务链，`transition_type` 表示领取后跳转。

样例：`mission_data[100000]` → type 1、condition_type 100003、数量 1、
奖励 item_category 103 / item_id 98 / 数量 100、时段 2021/02/24–2021/09/30。

## 二、成就与称号

| 表 | 行数 | 说明 |
|---|---|---|
| honor_data | 1,443 | 称号：rank, category, condition_type/value, step_group_id |
| champions_news_title | 467 | 赛事新闻标题 |
| champions_news_win_title | 580 | 胜利称号 |

`honor_data` 的 `category=800` 为默认类，`rank` 分级，
条件与任务同构（condition_type + condition_value），可直接复用同一判定器。

## 三、机制面板（按系统归类，行数为该组表合计）

| 系统 | 表数 | 行数 |
|---|---|---|
| 育成机制（training/scenario/turn/route/event/program/race…） | 44 | 37,635 |
| 比赛（race/champions/rating_race/league…） | 49 | 36,376 |
| 技能（skill*） | 9 | 11,726 |
| 角色（chara_*/character_*） | 14 | 84,988 |
| 支援卡（support_card/card_*） | 20 | 11,671 |
| 抽卡/商店（gacha/shop/exchange） | 22 | 135,675 |
| 剧情（story*/main_story/chara_story） | 26 | 14,842 |
| 活动（story_event/campaign/collect_raid） | 31 | 5,760 |
| 教程（tutorial_guide_data） | 1 | 395 |
| 其他 | 420 | 109,858 |

「其他」420 张表集中在 single_mode_09～15 各剧本分支、mission 子表、
音效/立绘资源映射、以及大量 id 映射表，全部已导出未被遗漏。

## 四、产物

- `out/mdb/<table>.jsonl`：644 个文件，105MB
- `out/mdb/_index.json`：每表行数、列名、字节数
- `out/game/*.jsonl`：任务/成就/奖励 80 张表的专题子集（7.3MB）
- `tools/mdb_dump_all.js`、`tools/game_tables.js`


---

# 来源：RACE_TAXONOMY.md

# 比赛体系分层（避免把三套混为一谈）

master.mdb 里「比赛」不是一个东西，至少四套独立体系，各自的表、驱动逻辑、结算都不同。

## 一、通用单场定义（所有体系共用的底层）

`race` **2,932 行**：赛场/距离/跑法/条件的底层定义，被下面各体系引用。
配套还有 `race_bgm` 628、`race_bgm_pattern` 74、`race_bib_color` 92、
`race_condition` 119、`race_running_rule` 等，合计 30 张表 28,530 行。

这一层**不属于任何玩法**，只是「一场比赛是什么」的静态数据。

## 二、育成内比赛（single mode）

| 表 | 行数 | 说明 |
|---|---|---|
| single_mode_race_group | 1,112 | 育成剧本内的赛程分组 |
| single_mode_race_live | 247 | 育成内胜利 Live 演出 |
| single_mode_race_unique_condition | 193 | 剧本专属参赛条件 |
| single_mode_race_restrict_event / _turn | 33 / 33 | 事件与回合限制 |
| single_mode_race_limit_reward | 1 | 限制赛奖励 |

共 6 张表 1,619 行。特征是**绑定回合**：比赛由 `TurnSystem` 在特定 turn 触发，
参赛资格来自剧本进度，结算进育成属性与技能点。

## 三、竞技场 / 冠军会议（champions）

`champions_*` 与 `rating_race_*` 共 29 张表 9,413 行，其中
`champions_news_chara_comment` 1,773、`champions_news_race` 211、
`champions_news_title` 467、`champions_evaluation_rate` 16、`champions_entry_reward` 2。

特征：**赛程是独立日程表**（有报名、有评级、有新闻/称号），
不消耗育成回合，结算产出评级与称号（`honor_data` 联动），
与育成内比赛只在 `race` 层共用数据。

## 四、团队 / 联赛（team）

`team_building_race_npc` 608、`team_stadium_race_result_motion` 142、
`team_building_team_race_set` 46、`team_building_sp_race_schedule` 40，共 836 行。

特征：**队伍为单位**，对手是 NPC 队伍表，赛程按 SP 赛日程走，
计分是队伍分而非个人名次。

## 五、其他独立入口

`challenge_match_race` 42（挑战赛）、`campaign_single_race_add_data` 112
与 `_reward` 336（活动加赛）——都是活动期挂载的独立入口，规则各自定义。

## 六、活动月赛

`campaign_single_race_add_data` 112 行 + `campaign_single_race_add_reward` 336 行。
特征：按活动期开关，比赛本体引用 `race`，奖励走独立表，活动结束即关闭入口。

## 七、大赛（冠军会议一类）

`champions_*` 21 张表 11,250 行：报名奖励 2、评级系数 16、新闻赛事 211、
新闻角色评论 1,773、胜利评论 1,637、称号 467 + 胜利称号 580。
特征：独立赛程与独立评级，产出称号与新闻，需要报名状态。

## 八、LOH（英雄联赛）

`heroes_*` 18 张表 806 行：heroes_data 17、heroes_final_stage_race 24、
heroes_league_rank 16、heroes_league_rank_reward_group 85、heroes_league_score 12、
heroes_race_condition 51、heroes_gauge 8、heroes_lottery_message 19。
特征：按联赛段位与积分匹配，有决赛阶段与抽选，段位奖励按组发放。

## 结论（工程上的约束）

1. 比赛**不能**做成一类对象：至少三种上下文（育成内 / 竞技场 / 团队），
   入口、资格、结算产物都不同。
2. 共用的只有 `race` 这一层静态定义与 `race_condition` 条件表。
3. 育成内比赛必须挂在回合系统上；竞技场与团队赛**不消耗育成回合**。
4. 代码上应按 `RaceContext` 分开实现：
   `SINGLE_MODE_TURN` / `CHAMPIONS` / `TEAM` / `EVENT_CHALLENGE`，
   共享 `RaceDefinition`（来自 race 表），各自实现 Schedule + Entry + Settlement。
