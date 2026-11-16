// 排行榜：人工维护的榜单。TGA 年度游戏按年列出获奖者与提名；其余是编辑推荐，不是销量或评分榜。
// 改动数据时同步更新 updatedAt 与来源；页面只读这份数据，不调用模型。

export interface RankingNominee {
  name: string;
  zh?: string;
}

export interface RankingYear {
  year: number;
  winner: string;
  winnerZh?: string;
  nominees: RankingNominee[];
  sourceUrl?: string;
}

export interface RankingItem {
  rank: number;
  name: string;
  zh?: string;
  platforms?: string[];
  note?: string;
}

export interface Ranking {
  slug: string;
  kind: "tga" | "editorial";
  title: string;
  description: string;
  sourceUrl?: string;
  updatedAt: string;
  years?: RankingYear[];
  items?: RankingItem[];
}

export const RANKINGS: readonly Ranking[] = [
  {
    "slug": "tga-game-of-the-year",
    "kind": "tga",
    "title": "TGA 年度游戏 2014–2025",
    "description": "The Game Awards 自 2014 年创办以来的年度游戏获奖者与其余提名，逐届核对 Wikipedia 各年条目。2025 年为目前最新一届，2026 年颁奖尚未举行。",
    "sourceUrl": "https://en.wikipedia.org/wiki/The_Game_Award_for_Game_of_the_Year",
    "updatedAt": "2026-11-16",
    "years": [
      {
        "year": 2014,
        "winner": "Dragon Age: Inquisition",
        "winnerZh": "龙腾世纪：审判",
        "nominees": [
          {
            "name": "Bayonetta 2",
            "zh": "猎天使魔女2"
          },
          {
            "name": "Dark Souls II",
            "zh": "黑暗之魂2"
          },
          {
            "name": "Hearthstone",
            "zh": "炉石传说"
          },
          {
            "name": "Middle-earth: Shadow of Mordor",
            "zh": "中土世界：暗影魔多"
          }
        ],
        "sourceUrl": "https://en.wikipedia.org/wiki/The_Game_Awards_2014"
      },
      {
        "year": 2015,
        "winner": "The Witcher 3: Wild Hunt",
        "winnerZh": "巫师3：狂猎",
        "nominees": [
          {
            "name": "Bloodborne",
            "zh": "血源诅咒"
          },
          {
            "name": "Fallout 4",
            "zh": "辐射4"
          },
          {
            "name": "Metal Gear Solid V: The Phantom Pain",
            "zh": "合金装备5：幻痛"
          },
          {
            "name": "Super Mario Maker",
            "zh": "超级马力欧制造"
          }
        ],
        "sourceUrl": "https://en.wikipedia.org/wiki/The_Game_Awards_2015"
      },
      {
        "year": 2016,
        "winner": "Overwatch",
        "winnerZh": "守望先锋",
        "nominees": [
          {
            "name": "Doom",
            "zh": "毁灭战士"
          },
          {
            "name": "Inside",
            "zh": "INSIDE"
          },
          {
            "name": "Titanfall 2",
            "zh": "泰坦陨落2"
          },
          {
            "name": "Uncharted 4: A Thief's End",
            "zh": "神秘海域4：盗贼末路"
          }
        ],
        "sourceUrl": "https://en.wikipedia.org/wiki/The_Game_Awards_2016"
      },
      {
        "year": 2017,
        "winner": "The Legend of Zelda: Breath of the Wild",
        "winnerZh": "塞尔达传说：旷野之息",
        "nominees": [
          {
            "name": "Horizon Zero Dawn",
            "zh": "地平线：零之曙光"
          },
          {
            "name": "Persona 5",
            "zh": "女神异闻录5"
          },
          {
            "name": "PlayerUnknown's Battlegrounds",
            "zh": "绝地求生"
          },
          {
            "name": "Super Mario Odyssey",
            "zh": "超级马力欧：奥德赛"
          }
        ],
        "sourceUrl": "https://en.wikipedia.org/wiki/The_Game_Awards_2017"
      },
      {
        "year": 2018,
        "winner": "God of War",
        "winnerZh": "战神",
        "nominees": [
          {
            "name": "Assassin's Creed Odyssey",
            "zh": "刺客信条：奥德赛"
          },
          {
            "name": "Celeste",
            "zh": "蔚蓝"
          },
          {
            "name": "Marvel's Spider-Man",
            "zh": "漫威蜘蛛侠"
          },
          {
            "name": "Monster Hunter: World",
            "zh": "怪物猎人：世界"
          },
          {
            "name": "Red Dead Redemption 2",
            "zh": "荒野大镖客：救赎2"
          }
        ],
        "sourceUrl": "https://en.wikipedia.org/wiki/The_Game_Awards_2018"
      },
      {
        "year": 2019,
        "winner": "Sekiro: Shadows Die Twice",
        "winnerZh": "只狼：影逝二度",
        "nominees": [
          {
            "name": "Control",
            "zh": "控制"
          },
          {
            "name": "Death Stranding",
            "zh": "死亡搁浅"
          },
          {
            "name": "Resident Evil 2",
            "zh": "生化危机2 重制版"
          },
          {
            "name": "Super Smash Bros. Ultimate",
            "zh": "任天堂明星大乱斗 特别版"
          },
          {
            "name": "The Outer Worlds",
            "zh": "天外世界"
          }
        ],
        "sourceUrl": "https://en.wikipedia.org/wiki/The_Game_Awards_2019"
      },
      {
        "year": 2020,
        "winner": "The Last of Us Part II",
        "winnerZh": "最后生还者 第二部",
        "nominees": [
          {
            "name": "Animal Crossing: New Horizons",
            "zh": "集合啦！动物森友会"
          },
          {
            "name": "Doom Eternal",
            "zh": "毁灭战士：永恒"
          },
          {
            "name": "Final Fantasy VII Remake",
            "zh": "最终幻想7 重制版"
          },
          {
            "name": "Ghost of Tsushima",
            "zh": "对马岛之魂"
          },
          {
            "name": "Hades",
            "zh": "哈迪斯"
          }
        ],
        "sourceUrl": "https://en.wikipedia.org/wiki/The_Game_Awards_2020"
      },
      {
        "year": 2021,
        "winner": "It Takes Two",
        "winnerZh": "双人成行",
        "nominees": [
          {
            "name": "Deathloop",
            "zh": "死亡循环"
          },
          {
            "name": "Metroid Dread",
            "zh": "密特罗德 生存恐惧"
          },
          {
            "name": "Psychonauts 2",
            "zh": "脑航员2"
          },
          {
            "name": "Ratchet & Clank: Rift Apart",
            "zh": "瑞奇与叮当：时空跳转"
          },
          {
            "name": "Resident Evil Village",
            "zh": "生化危机8：村庄"
          }
        ],
        "sourceUrl": "https://en.wikipedia.org/wiki/The_Game_Awards_2021"
      },
      {
        "year": 2022,
        "winner": "Elden Ring",
        "winnerZh": "艾尔登法环",
        "nominees": [
          {
            "name": "A Plague Tale: Requiem",
            "zh": "瘟疫传说：安魂曲"
          },
          {
            "name": "God of War Ragnarök",
            "zh": "战神：诸神黄昏"
          },
          {
            "name": "Horizon Forbidden West",
            "zh": "地平线：西之绝境"
          },
          {
            "name": "Stray",
            "zh": "迷失"
          },
          {
            "name": "Xenoblade Chronicles 3",
            "zh": "异度神剑3"
          }
        ],
        "sourceUrl": "https://en.wikipedia.org/wiki/The_Game_Awards_2022"
      },
      {
        "year": 2023,
        "winner": "Baldur's Gate 3",
        "winnerZh": "博德之门3",
        "nominees": [
          {
            "name": "Alan Wake 2",
            "zh": "心灵杀手2"
          },
          {
            "name": "Marvel's Spider-Man 2",
            "zh": "漫威蜘蛛侠2"
          },
          {
            "name": "Resident Evil 4",
            "zh": "生化危机4 重制版"
          },
          {
            "name": "Super Mario Bros. Wonder",
            "zh": "超级马力欧兄弟 惊奇"
          },
          {
            "name": "The Legend of Zelda: Tears of the Kingdom",
            "zh": "塞尔达传说：王国之泪"
          }
        ],
        "sourceUrl": "https://en.wikipedia.org/wiki/The_Game_Awards_2023"
      },
      {
        "year": 2024,
        "winner": "Astro Bot",
        "winnerZh": "宇宙机器人",
        "nominees": [
          {
            "name": "Balatro",
            "zh": "小丑牌"
          },
          {
            "name": "Black Myth: Wukong",
            "zh": "黑神话：悟空"
          },
          {
            "name": "Elden Ring Shadow of the Erdtree",
            "zh": "艾尔登法环：黄金树幽影"
          },
          {
            "name": "Final Fantasy VII Rebirth",
            "zh": "最终幻想7 重生"
          },
          {
            "name": "Metaphor: ReFantazio",
            "zh": "暗喻幻想：ReFantazio"
          }
        ],
        "sourceUrl": "https://en.wikipedia.org/wiki/The_Game_Awards_2024"
      },
      {
        "year": 2025,
        "winner": "Clair Obscur: Expedition 33",
        "winnerZh": "光与影：33号远征队",
        "nominees": [
          {
            "name": "Death Stranding 2: On the Beach",
            "zh": "死亡搁浅2：冥滩之上"
          },
          {
            "name": "Donkey Kong Bananza",
            "zh": "咚奇刚 蕉力全开"
          },
          {
            "name": "Hades II",
            "zh": "哈迪斯2"
          },
          {
            "name": "Hollow Knight: Silksong",
            "zh": "空洞骑士：丝之歌"
          },
          {
            "name": "Kingdom Come: Deliverance II",
            "zh": "天国：拯救2"
          }
        ],
        "sourceUrl": "https://en.wikipedia.org/wiki/The_Game_Awards_2025"
      }
    ]
  },
  {
    "slug": "couples",
    "kind": "editorial",
    "title": "适合情侣的双人游戏",
    "description": "编辑推荐，不是销量或评分榜。挑选标准是两个人能一起玩完、分工明确、吵架概率低；名次只代表我们建议的上手顺序。",
    "updatedAt": "2026-11-16",
    "items": [
      {
        "rank": 1,
        "name": "It Takes Two",
        "zh": "双人成行",
        "platforms": [
          "PC",
          "PS5",
          "PS4",
          "Xbox Series X|S",
          "Xbox One",
          "Switch",
          "Switch 2"
        ],
        "note": "全程强制双人合作，玩法每关一换，剧情和关卡都为两个人设计，是这类游戏里最稳的第一选择。"
      },
      {
        "rank": 2,
        "name": "Split Fiction",
        "zh": "双影奇境",
        "platforms": [
          "PC",
          "PS5",
          "Xbox Series X|S"
        ],
        "note": "同一工作室的新作，科幻与奇幻两个世界来回切换，节奏更快，适合已经玩过《双人成行》的两个人。"
      },
      {
        "rank": 3,
        "name": "Overcooked! 2",
        "zh": "胡闹厨房2",
        "platforms": [
          "PC",
          "PS5",
          "PS4",
          "Xbox Series X|S",
          "Xbox One",
          "Switch"
        ],
        "note": "分工做菜的经典派对合作，关卡短、失败成本低，适合边聊天边玩，也考验两个人的沟通。"
      },
      {
        "rank": 4,
        "name": "Portal 2",
        "zh": "传送门2",
        "platforms": [
          "PC",
          "PS3",
          "Xbox 360"
        ],
        "note": "双人解谜的标杆，靠传送门互相配合，没有操作门槛，适合喜欢动脑而不是拼手速的组合。"
      },
      {
        "rank": 5,
        "name": "Unravel Two",
        "zh": "毛线小精灵2",
        "platforms": [
          "PC",
          "PS4",
          "Xbox One",
          "Switch"
        ],
        "note": "两款毛线小人被一根线连在一起，画面温柔、难度友好，适合想轻松通关的情侣。"
      },
      {
        "rank": 6,
        "name": "A Way Out",
        "zh": "逃出生天",
        "platforms": [
          "PC",
          "PS4",
          "Xbox One"
        ],
        "note": "双人越狱题材，剧情 driven、操作简单，像一起看并演完一部犯罪电影。"
      },
      {
        "rank": 7,
        "name": "Stardew Valley",
        "zh": "星露谷物语",
        "platforms": [
          "PC",
          "PS5",
          "PS4",
          "Xbox Series X|S",
          "Xbox One",
          "Switch",
          "iOS",
          "Android"
        ],
        "note": "一起种田、钓鱼、下矿，没有时间压力，适合喜欢长期慢慢经营的两个人。"
      },
      {
        "rank": 8,
        "name": "Minecraft",
        "zh": "我的世界",
        "platforms": [
          "PC",
          "PS5",
          "PS4",
          "Xbox Series X|S",
          "Xbox One",
          "Switch",
          "iOS",
          "Android"
        ],
        "note": "共同造一个家的自由度最高，玩法全凭自己定，适合一人爱折腾、一人爱陪伴的组合。"
      },
      {
        "rank": 9,
        "name": "Cuphead",
        "zh": "茶杯头",
        "platforms": [
          "PC",
          "PS4",
          "Xbox One",
          "Switch"
        ],
        "note": "复古手绘风格的横版射击，双人模式难度高但成就感强，适合都愿意反复练习的玩家。"
      },
      {
        "rank": 10,
        "name": "Human: Fall Flat",
        "zh": "人类一败涂地",
        "platforms": [
          "PC",
          "PS5",
          "PS4",
          "Xbox Series X|S",
          "Xbox One",
          "Switch",
          "iOS",
          "Android"
        ],
        "note": "软体人物理闯关，操作笨拙反而好笑，输赢不重要，适合当轻松的睡前小游戏。"
      },
      {
        "rank": 11,
        "name": "Moving Out",
        "zh": "胡闹搬家",
        "platforms": [
          "PC",
          "PS4",
          "Xbox One",
          "Switch"
        ],
        "note": "一起搬家具的物理喜剧，和《胡闹厨房》同类的吵吵闹闹，关卡更短更适合碎片时间。"
      },
      {
        "rank": 12,
        "name": "Baldur's Gate 3",
        "zh": "博德之门3",
        "platforms": [
          "PC",
          "PS5",
          "Xbox Series X|S",
          "macOS"
        ],
        "note": "如果两个人都喜欢剧情和角色扮演，可以一起开一局长线跑团，选择多、代入感强，适合慢慢玩上几十小时。"
      }
    ]
  },
  {
    "slug": "kids-switch",
    "kind": "editorial",
    "title": "适合小朋友的 Switch 游戏",
    "description": "编辑推荐，不是销量或评分榜。以操作简单、画面友好、可以家长陪玩为标准，按建议入手的先后排序。",
    "updatedAt": "2026-11-16",
    "items": [
      {
        "rank": 1,
        "name": "Super Mario Odyssey",
        "zh": "超级马力欧：奥德赛",
        "platforms": [
          "Switch"
        ],
        "note": "3D 马力欧的入门作，附身玩法直观，双人模式可以让家长控制帽子协助，难度对小朋友友好。"
      },
      {
        "rank": 2,
        "name": "Mario Kart 8 Deluxe",
        "zh": "马力欧卡丁车8 豪华版",
        "platforms": [
          "Switch"
        ],
        "note": "有自动加速和转向辅助，最小的孩子也能跑完一圈；一台机器四人分屏，适合全家一起玩。"
      },
      {
        "rank": 3,
        "name": "Animal Crossing: New Horizons",
        "zh": "集合啦！动物森友会",
        "platforms": [
          "Switch"
        ],
        "note": "没有失败和倒计时，钓鱼、抓虫、布置小岛，节奏慢，适合当作每天十分钟的放松时间。"
      },
      {
        "rank": 4,
        "name": "Kirby and the Forgotten Land",
        "zh": "星之卡比 探索发现",
        "platforms": [
          "Switch"
        ],
        "note": "卡比可以吸收能力变身，关卡短、容错高，双人模式让家长当帮手，是很好的第一款 3D 平台游戏。"
      },
      {
        "rank": 5,
        "name": "Super Mario Bros. Wonder",
        "zh": "超级马力欧兄弟 惊奇",
        "platforms": [
          "Switch"
        ],
        "note": "横版马力欧的最新作，选耀西或偷天兔基本不会死，四人同屏，适合兄弟姐妹一起过关。"
      },
      {
        "rank": 6,
        "name": "Super Mario 3D World + Bowser's Fury",
        "zh": "超级马力欧 3D 世界 + 狂怒世界",
        "platforms": [
          "Switch"
        ],
        "note": "3D 关卡加合作模式，节奏比《奥德赛》更线性，四个人一起玩热闹又不至于迷路。"
      },
      {
        "rank": 7,
        "name": "Pokémon Scarlet / Violet",
        "zh": "宝可梦 朱／紫",
        "platforms": [
          "Switch"
        ],
        "note": "开放世界抓宝可梦，收集和养成的驱动力强；可以和朋友联机交换，适合已经能独立阅读的孩子。"
      },
      {
        "rank": 8,
        "name": "Mario Party Superstars",
        "zh": "马力欧派对 超级巨星",
        "platforms": [
          "Switch"
        ],
        "note": "一盘棋加几十个小游戏，规则简单、回合短，是家庭聚会时最容易让小朋友笑出声的选择。"
      },
      {
        "rank": 9,
        "name": "Yoshi's Crafted World",
        "zh": "耀西的手工世界",
        "platforms": [
          "Switch"
        ],
        "note": "纸艺风格横版闯关，可以两人合作，难度低、音乐温柔，适合学龄前到小学低年级。"
      },
      {
        "rank": 10,
        "name": "Captain Toad: Treasure Tracker",
        "zh": "蘑菇队长：宝藏追踪",
        "platforms": [
          "Switch"
        ],
        "note": "以观察和转视角为主的小体量解谜，不需要快速反应，适合亲子轮流想关卡。"
      },
      {
        "rank": 11,
        "name": "New Super Mario Bros. U Deluxe",
        "zh": "新超级马力欧兄弟U 豪华版",
        "platforms": [
          "Switch"
        ],
        "note": "经典 2D 马力欧合集，关卡多、可四人同玩；选偷天兔可以大幅降低难度，适合当作长期备选。"
      },
      {
        "rank": 12,
        "name": "Ring Fit Adventure",
        "zh": "健身环大冒险",
        "platforms": [
          "Switch"
        ],
        "note": "把运动做成闯关，强度可调，适合精力旺盛的小朋友放电，家长也能一起练。"
      }
    ]
  },
  {
    "slug": "aaa-starters",
    "kind": "editorial",
    "title": "值得一玩的 3A 入门作",
    "description": "编辑推荐，不是销量或评分榜。面向第一次认真玩大制作的人，优先选画面好、引导清楚、难度可调的作品，按上手顺序排序。",
    "updatedAt": "2026-11-16",
    "items": [
      {
        "rank": 1,
        "name": "Marvel's Spider-Man Remastered",
        "zh": "漫威蜘蛛侠 重制版",
        "platforms": [
          "PC",
          "PS5"
        ],
        "note": "摆荡手感几乎零门槛，演出像大片，战斗可以调难度，是最容易让人感到“3A 值回票价”的一款。"
      },
      {
        "rank": 2,
        "name": "God of War",
        "zh": "战神",
        "platforms": [
          "PC",
          "PS5",
          "PS4"
        ],
        "note": "一镜到底的叙事和扎实的打击感，主线清晰、地图不绕，适合作为动作冒险的第一课。"
      },
      {
        "rank": 3,
        "name": "Uncharted 4: A Thief's End",
        "zh": "神秘海域4：盗贼末路",
        "platforms": [
          "PC",
          "PS5",
          "PS4"
        ],
        "note": "攀爬、解谜、枪战轮换着来，节奏像电影，操作压力小，适合想先看故事的人。"
      },
      {
        "rank": 4,
        "name": "Red Dead Redemption 2",
        "zh": "荒野大镖客：救赎2",
        "platforms": [
          "PC",
          "PS4",
          "Xbox One"
        ],
        "note": "开放世界的细节和氛围仍是标杆，节奏慢、需要耐心，但一旦进入就很难出来。"
      },
      {
        "rank": 5,
        "name": "The Witcher 3: Wild Hunt",
        "zh": "巫师3：狂猎",
        "platforms": [
          "PC",
          "PS5",
          "PS4",
          "Xbox Series X|S",
          "Xbox One",
          "Switch"
        ],
        "note": "支线写得比很多主线还好，难度可调，适合喜欢剧情和选择的玩家；Switch 版也能随身玩。"
      },
      {
        "rank": 6,
        "name": "Cyberpunk 2077",
        "zh": "赛博朋克2077",
        "platforms": [
          "PC",
          "PS5",
          "Xbox Series X|S"
        ],
        "note": "夜之城的密度和美术独一份，第一人称沉浸感强，适合喜欢科幻和角色扮演的人。"
      },
      {
        "rank": 7,
        "name": "Horizon Zero Dawn",
        "zh": "地平线：零之曙光",
        "platforms": [
          "PC",
          "PS5",
          "PS4"
        ],
        "note": "机械兽狩猎的核心循环清楚，潜行和弓箭对新手友好，世界观设定也很抓人。"
      },
      {
        "rank": 8,
        "name": "Assassin's Creed Odyssey",
        "zh": "刺客信条：奥德赛",
        "platforms": [
          "PC",
          "PS4",
          "Xbox One"
        ],
        "note": "古希腊大地图、海战和对话选择都有，内容量大、打法自由，适合想一款玩很久的人。"
      },
      {
        "rank": 9,
        "name": "Ghost of Tsushima",
        "zh": "对马岛之魂",
        "platforms": [
          "PC",
          "PS5",
          "PS4"
        ],
        "note": "画面和美术极强，战斗可以走潜行也可以正面拼刀，指引用风代替小地图，体验很顺。"
      },
      {
        "rank": 10,
        "name": "The Last of Us Part I",
        "zh": "最后生还者 第一部",
        "platforms": [
          "PC",
          "PS5"
        ],
        "note": "线性叙事、资源紧张，重制版操作和画面都现代；故事沉重，适合能接受压抑题材的玩家。"
      },
      {
        "rank": 11,
        "name": "Forza Horizon 5",
        "zh": "极限竞速：地平线5",
        "platforms": [
          "PC",
          "Xbox Series X|S",
          "Xbox One"
        ],
        "note": "开放式赛车，辅助线齐全、撞了也能继续开，是竞速类里最容易上手的一款。"
      },
      {
        "rank": 12,
        "name": "Star Wars Jedi: Fallen Order",
        "zh": "星球大战 绝地：陨落的武士团",
        "platforms": [
          "PC",
          "PS5",
          "PS4",
          "Xbox Series X|S",
          "Xbox One"
        ],
        "note": "光剑动作加轻度类魂地图，难度可调，星战氛围足，适合想试试动作游戏的新手。"
      }
    ]
  }
];

export function rankingBySlug(slug: string): Ranking | null {
  return RANKINGS.find((r) => r.slug === slug) ?? null;
}
