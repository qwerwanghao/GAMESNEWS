// 游戏推荐：人工挑选的场景必玩清单与历年 TGA 年度游戏必玩回顾，每款附权威媒体深度评测原文与核心简述。
// 改动数据时同步更新 updatedAt 与评测链接；页面只读这份数据，不调用模型。

export interface PickReview {
  title: string;
  source: string;
  url: string;
  summary: string;
}

export interface PickNominee {
  name: string;
  zh?: string;
}

export interface PickYear {
  year: number;
  winner: string;
  winnerZh?: string;
  review: PickReview;
  nominees: PickNominee[];
  sourceUrl?: string;
}

export interface PickItem {
  rank: number;
  name: string;
  zh?: string;
  platforms?: string[];
  note: string;
  review: PickReview;
}

export interface PickCollection {
  slug: string;
  kind: "tga" | "editorial";
  label: string;
  title: string;
  description: string;
  sourceUrl?: string;
  updatedAt: string;
  years?: PickYear[];
  items?: PickItem[];
}

const REVIEWS = {
  "It Takes Two": {
    title: "《双人成行》评测 9.5 分：执子之手，共渡难关",
    source: "游民星空",
    url: "https://www.gamersky.com/review/202103/1374971.shtml",
    summary: "游民星空给出 9.5 分高度评价，盛赞其几乎每一关都推翻重来的机制创意与顶级电影级分镜表现。虚幻引擎打造的童话微观场景极具沉浸感，全程强制分屏合作不仅未显掣肘，反而天然促进同伴沟通与精准站位配合，在解决感情危机的笑闹过程中兼具扎实的操作手感与丰富小游戏，唯一前提是必须找到固定的双人搭档共同通关。",
  },
  "Split Fiction": {
    title: "《双影奇境》评测 10 分",
    source: "IGN 中国",
    url: "https://www.ign.com.cn/split-fiction/53230/review/shuang-ying-qi-jing-ping-ce-10-fen-ign-zhong-guo",
    summary: "IGN 中国打出 10 分满分评价，认为 Hazelight 将双人合作体验再次推向高峰。两位性格迥异的作家穿梭于科幻霓虹与奇幻魔法交织的独立章节，平台跳跃、载具追逐与机制复杂的 Boss 战对彼此分工配合提出极高默契要求，分屏视觉奇观层出不穷，配合“好友通行证”一人购买两人联机的低门槛设定，堪称情侣与搭档必玩之作。",
  },
  "Overcooked! 2": {
    title: "《胡闹厨房2》游民评测 8.7 分：接住！你的炸鸡在天上",
    source: "游民星空",
    url: "https://www.gamersky.com/review/201808/1085744.shtml",
    summary: "评测给出 8.7 分肯定其全面进化，最大亮点在于新增“投掷”动作，让食材可直接跨越地形扔给队友或丢进锅里，大幅削减无聊折返跑并衍生更高阶的分工战术。新增的动态传送带、热气球和时空裂缝厨房让混乱程度翻倍，同时终于补全官方在线联机。节奏欢快刺激但高星通关极考验沟通情绪控制，是最经典的聚会“友尽试金石”。",
  },
  "Portal 2": {
    title: "Portal 2 Review",
    source: "IGN",
    url: "https://www.ign.com/articles/2011/04/19/portal-2-review",
    summary: "IGN 给予 9.5 分编辑选择评价，盛赞《传送门2》在初代精妙空间谜题之上拓展出极其丰满的剧本与黑色幽默角色演绎。除了出色的单人主线，本作独立构建的双人合作战役彻底告别“一人看一人玩”，几乎每处机关都要求两名玩家利用两对传送门同步计算落点与时间差，用脑力共创取代拼手速，重定义了解谜合作的行业标准。",
  },
  "Unravel Two": {
    title: "《毛线小精灵2》评测 8.2 分：属于 EA 的文艺小清新之梦",
    source: "游民星空",
    url: "https://www.gamersky.com/review/201806/1061378.shtml",
    summary: "游民星空给出 8.2 分，重点肯定两只毛线小人通过一根毛线物理相连的核心机制：既能互相荡秋千、搭起毛线桥、合力拉拽重物，也能随时缠绕交由单人操作。自然北欧风光与温柔配乐营造出极具疗愈感的视听氛围，中后期隐藏挑战关也颇具深度；美中不足是主线约 5 小时偏短且隐晦叙事代入感略逊于初代，适合偏好轻柔步调的玩家。",
  },
  "A Way Out": {
    title: "《逃出生天》IGN 8.3 分：兄弟情深、结局冲击性很大",
    source: "游民星空",
    url: "https://www.gamersky.com/news/201803/1028014.shtml",
    summary: "评测肯定本作大胆舍弃单人模式、强制双人动态分屏的实验价值。两位性格互补的主角在约 6 小时紧凑流程里轮番体验越狱潜行、汽车追逐、协力攀爬与街边小游戏，操作门槛温和却极具七十年代美式犯罪片质感；真正封神之处在于终章极具冲击力的剧情反转，重玩性虽不高，但留给两位玩家的共同回忆十分深刻。",
  },
  "Stardew Valley": {
    title: "Stardew Valley Review (2024)",
    source: "IGN",
    url: "https://www.ign.com/articles/stardew-valley-review-2024",
    summary: "IGN 在历经数个大版本更新后为本作重评 10 分满分，称其不仅是农场模拟品类无法逾越的巅峰，更是独立游戏长线演化的典范。清晨照料农田、午后钓鱼社交、夜间深入矿洞搏杀构成完美自洽的心流循环，随着姜岛与多人农场等巨量内容加入，两个人在毫无倒计时逼迫的鹈鹕镇里可以各忙各的又随时汇合，体验极度治愈且极其杀时间。",
  },
  "Minecraft": {
    title: "Minecraft Review",
    source: "IGN",
    url: "https://www.ign.com/articles/2011/11/24/minecraft-review",
    summary: "IGN 在正式版评测中盛赞其以看似粗糙的方块与像素构建出电子游戏史上罕见的自由沙盒舞台。游戏几乎不预设固定通关路线，将资源采集、红石机械、地下探险与史诗建筑全部交给玩家自行编织故事。在双人或多人联机时，一个人专注建筑美学、另一个负责下矿打怪搞基建的天然分工，能把最平淡的探险变成充满想象力的长期共创。",
  },
  "Cuphead": {
    title: "《茶杯头》评测 9.1 分：持续近百年的复古狂欢",
    source: "游民星空",
    url: "https://www.gamersky.com/review/201710/963706.shtml",
    summary: "游民星空给出 9.1 分，盛赞开发团队历时数年纯手工绘制上世纪三十年代橡皮管动画与实录爵士乐配乐的匠心，每一场多阶段变形 Boss 战都是一出艺术演出。但华丽皮囊之下是毫不妥协的硬核横版射击挑战，密集弹幕与极严苛的无敌帧考验双人反复背板与相互拍灵魂救场，推荐给心态稳定且享受攻克难关成就感的组合。",
  },
  "Human: Fall Flat": {
    title: "Human: Fall Flat Review",
    source: "IGN",
    url: "https://www.ign.com/articles/2016/07/28/human-fall-flat-review",
    summary: "IGN 指出游戏故意设计了四肢软绵、抓墙笨拙的物理操纵手感，这种看似让人抓狂的操控却把原本常规的梦境物理谜题变成喜剧效果拉满的“失误现场”。关卡通关答案开放，单人游玩久了略显孤单，一旦换成双人或多人联机彼此拉扯拽坠悬崖、用奇葩走位拆解机关，输赢瞬间变得不再重要，纯粹的笑声才是它最大的价值。",
  },
  "Moving Out": {
    title: "《胡闹搬家》评测：只管快乐搬家，无需担心分手",
    source: "篝火营地",
    url: "https://gouhuo.qq.com/content/detail/0_20200427121801_eyhZm0xNR",
    summary: "篝火营地重点赞扬了《胡闹搬家》与《胡闹厨房》截然不同的轻松容错体验：面对沉重的沙发与冰箱，双人搭档可以砸窗抄近路、同步摇晃甩飞家具上车，失败惩罚温和且每关耗时极短。虽需留意初代主打本地同屏而非线上跨地联机，但提供丰富无障碍辅助调节与搞怪物理破坏交互，非常适合朋友或情侣利用碎片时间随时热闹一把。",
  },
  "Baldur's Gate 3": {
    title: "IGN《博德之门 3》评测：10 分",
    source: "IGN 中国",
    url: "https://www.ign.com.cn/baldurs-gate-iii/45652/review/ignbo-de-zhi-men-3-ping-ce-10-fen",
    summary: "IGN 给出 10 分满分并称之为现代 CRPG 的绝对里程碑。游戏以龙与地下城规则为基础打造出罕见的自由回应体系，无论用嘴炮劝降、环境法术地形杀还是潜行偷窃，世界几乎从不否定你的突发奇想。丰满的队友群像、全语音演绎与策略感十足的回合战斗虽对新手有百余小时慢热门槛，却是喜欢一起长期跑团叙事的绝佳史诗选择。",
  },
  "Super Mario Odyssey": {
    title: "《超级马力欧：奥德赛》测评",
    source: "IGN 中国",
    url: "https://www.ign.com.cn/super-mario-odyssey/15358/chao-ji-ma-li-ou-ao-de-sai-ce-ping",
    summary: "IGN 赋予本作 10 分满分盛誉，认为“帽子凯比”带来的附身机制彻底盘活了传统 3D 平台跳跃玩法，马力欧得以化身恐龙、坦克与炮弹刺客解决箱庭谜题。地图各处布满低门槛的创意月亮收集目标，游戏取消残酷“命数”惩罚并融合精妙的 2D 像素壁画切换与庆典演出，既能让新手和儿童轻松通关，也为高玩藏足了极限身法空间。",
  },
  "Mario Kart 8 Deluxe": {
    title: "《马力欧赛车8 豪华版》测评",
    source: "IGN 中国",
    url: "https://www.ign.com.cn/mlasc8hhb/16737/ma-li-ou-sai-che-8hao-hua-ban-ce-ping",
    summary: "IGN 中国给予 9.0 分高度肯定，认为本作兼顾最广泛的合家欢易用性与极高的赛道竞技水准。针对儿童与入门玩家提供的自动加速和“防掉落智能转向”辅助，让最小的孩子都能安心跑完反重力赛道；老手则能钻研紫火花漂移、近道甩尾与道具反制，再配合彻底重做的真·对战气球模式与同屏分屏体验，堪称 Switch 人手必备聚会神作。",
  },
  "Animal Crossing: New Horizons": {
    title: "《集合啦！动物森友会》GI 评测 9 分：欢迎回家",
    source: "篝火营地",
    url: "https://gouhuo.qq.com/content/detail/0_20200317185928_ympEol42T",
    summary: "篝火营地转载的 Game Informer 9 分评测指出，无人岛开荒计划与 DIY 手工制造为传统“动森”赋予了前所未有的创作自主权，高自由度地形改造能让玩家从零规划梦想家园。现实同步的时间流动、全无失败惩罚与倒计时焦虑的游戏节奏，配合抓虫钓鱼收集博物馆图鉴与友邻互访串门，带来温暖平静的“反焦虑”每日慢生活体验。",
  },
  "Kirby and the Forgotten Land": {
    title: "《星之卡比：探索发现》游民评测 9.0 分：粉色恶魔的奇妙冒险",
    source: "游民星空",
    url: "https://www.gamersky.com/review/202203/1471081.shtml",
    summary: "游民星空给出 9.0 分，赞赏系列首部全 3D 关卡新作在立体空间的流畅移动手感与色彩明快的废土童话氛围。新增“塞满嘴变形”让卡比吞下汽车、自动贩卖机等大件物品解谜战斗，视觉喜剧效果拉满；复制能力还可逐阶强化进化。支持双人协作控制瓦豆鲁迪帮手，虽部分变形形态意犹未尽，但宽容度与趣味性非常适合儿童和亲子开荒。",
  },
  "Super Mario Bros. Wonder": {
    title: "IGN《超级马力欧兄弟 惊奇》评测：9 分",
    source: "IGN 中国",
    url: "https://www.ign.com.cn/super-mario-bros-wonder/46503/review/ignchao-ji-ma-li-ou-xiong-di-liang-qi-ping-ce-9-fen",
    summary: "IGN 给予 9 分，赞赏本作以“惊奇种子”颠覆横版卷轴套路，几乎每进入一关都会遇见水管扭动奔跑或视听变调的奇幻演出，彻底告别“新超马”时代的审美疲劳。大象变身、多样的徽章被动能力与随时冒泡鼓励玩家的“闲聊花花”趣味倍增，再加选耀西或偷天兔即可免伤过关的无压同屏协作设计，成就了近年最友好的 2D 平台神作。",
  },
  "Super Mario 3D World + Bowser's Fury": {
    title: "《超级马力欧 3D 世界 + 狂怒世界》评测",
    source: "IGN 中国",
    url: "https://www.ign.com.cn/sm3dworldfury/31400/review/chao-ji-ma-li-ou-3d-shi-jie-kuang-nu-shi-jie-ping-ce",
    summary: "IGN 中国评测指出本作融合“经典线性 3D 闯关合家欢”与“全无缝开放试验田”两大迥异体验：本体关卡节奏清脆明快、猫咪铃铛等变身直观有趣，四人同屏闯关热闹不容易迷路；附加的《狂怒世界》则在孤岛海域探索中引入压迫感十足的巨型库巴周期来袭与小库巴协同机制，尽管镜头偶有死角，整体体量对 Switch 新玩家极其超值。",
  },
  "Pokémon Scarlet / Violet": {
    title: "《宝可梦：朱/紫》游民评测 8.5 分：你这 PPT 保熟吗？",
    source: "游民星空",
    url: "https://www.gamersky.com/review/202211/1539762.shtml",
    summary: "评测鲜明点出《朱／紫》“设计满分、技术拖累”的两面性：首次真正贯通无缝开放世界与道馆、传说、天星队三条自由并行的主线，让全地图寻宝与生态抓宠的沉迷感达到系列新高，第零区剧情更收获一致好口碑；但发售后持续存在的远景掉帧、贴图粗糙和穿模 bug 确实如鲠在喉，更适合能专注探索剧情与回合养成且能包容画面的玩家。",
  },
  "Mario Party Superstars": {
    title: "Mario Party Superstars Review (Switch)",
    source: "Nintendo Life",
    url: "https://www.nintendolife.com/reviews/nintendo-switch/mario-party-superstars",
    summary: "Nintendo Life 打出 8/10 高分，称之为写给派对黄金时代的一封诚意情书。游戏彻底回归传统走格子掷骰买星星规则，高清重制 N64 经典 5 大棋盘与全系列高人气 100 款纯按键迷你小游戏，抛弃强制体感令握持舒适度显著提高；新增离线中断存档与稳定全模式线上匹配更是解决了长局聚会难的痛点，只是首发 5 张大图长期连玩略嫌少了些。",
  },
  "Yoshi's Crafted World": {
    title: "《耀西的手工世界》IGN 评测 7.8 分：优质创新「硬盒」游戏",
    source: "篝火营地",
    url: "https://gouhuo.qq.com/content/detail/0_20190329173239_RYbjWZEO8",
    summary: "评测点赞其令人耳目一新的硬纸板手工世界观：纸箱山脉、饮料罐高塔与棉花云彩质感逼真，每个关卡还支持“反向重游”寻回小狗以变换观察视角。难度整体偏温柔且自带防护硬纸箱服装与随时无限停空，支持自由瞄准投蛋与双人配合；对于寻找紧张挑战的硬核动作玩家略嫌平缓，却是低龄小朋友入门横版探索的理想温床。",
  },
  "Captain Toad: Treasure Tracker": {
    title: "《蘑菇队长：宝藏追踪》游民星空点评 8.6 分：解谜游戏的典范之作",
    source: "游民星空",
    url: "https://www.gamersky.com/review/201411/494316.shtml",
    summary: "游民星空给予 8.6 分高度肯定，称赞游戏大胆拿掉了马力欧系列最经典的跳跃按键，迫使玩家通过手动旋转每一座精致的 3D 微缩立方箱庭，从死角、阴影、齿轮机关与敌人巡逻隙缝中拼出通路。关卡短小精致却设计密实，Switch 版补充双人协作与新主题地图，不需要手眼高速配合，极适合家长和孩子轮流观察画面解闷闯关。",
  },
  "New Super Mario Bros. U Deluxe": {
    title: "New Super Mario Bros. U Deluxe Review",
    source: "IGN",
    url: "https://www.ign.com/articles/2019/01/09/new-super-mario-bros-u-deluxe-review",
    summary: "IGN 评测认为本作虽然美术延续传统“New”系风格显得略微保守，但打包原版正篇及节奏更刺激的《新超级路易吉 U》共计 164 个精选横版关卡，内容扎实耐玩。最值得一提是新增奇诺比珂与接触敌兵不受常规伤害的“偷天兔”，自带官方无压力难度调档，让新手与小朋友也能在四人混战中顺利跑完每一张精密版图。",
  },
  "Ring Fit Adventure": {
    title: "从健身爱好者的角度看，《健身环大冒险》真的有效果吗？",
    source: "篝火营地",
    url: "https://gouhuo.qq.com/content/detail/0_20191025115314_zPTmUfauG",
    summary: "篝火营地结合实际运动体验深入拆解了 Ring-Con 弹力环与腿部感应带在抗阻深蹲、平板支撑及有氧慢跑上的识别精度。评测认为游戏在开始前结合年龄体重科学调节强度，并把标准体式包装进闯关打怪正反馈，极大降低迈出锻炼第一步的枯燥门槛；虽无法替代大重量增肌训练，却是久坐家庭成员建立每日轻运动习惯的顶尖启蒙之作。",
  },
  "Marvel's Spider-Man Remastered": {
    title: "《漫威蜘蛛侠：重制版》评测 8.6 分：进化的“小虫”",
    source: "游民星空",
    url: "https://www.gamersky.com/review/202208/1507735.shtml",
    summary: "游民星空打出 8.6 分，称赞重制版通过高帧率支持、曼哈顿摩天大楼光线追踪反射及近乎瞬间的加载速度让蛛丝摆荡与空战连招质感跃升新台阶。剧情以电影级质感兼顾超英大片演出与彼得·帕克生活挣扎，战斗可自由调整难度或借蛛丝道具控场，美中不足在于中后期清据点支线偏公式化且强制潜行偏慢，依然是最易入坑的 3A 爽游典范。",
  },
  "God of War": {
    title: "《战神》测评",
    source: "IGN 中国",
    url: "https://www.ign.com.cn/zs2018game/21378/zhan-shen-ce-ping",
    summary: "IGN 盛赞这趟北欧转型是一场“情感与动作美学俱佳的史诗旅程”。游戏大胆摒弃旧三部曲固定机位与快节奏砍杀，采用惊人的“全场一镜到底”越肩运镜描绘奎托斯与儿子阿特柔斯共行成长的克制父爱；会飞回手掌的利维坦之斧带来极强打击质感与立体战斗节奏，围绕九界之湖水位的半开放地图探索紧凑有度，新手也可轻松按难度梯度融入。",
  },
  "Uncharted 4: A Thief's End": {
    title: "《神秘海域4》游民星空评测 9.2 分：第四部游戏 第一部电影",
    source: "游民星空",
    url: "https://www.gamersky.com/review/201605/751978.shtml",
    summary: "游民星空给予 9.2 分评价，将其称作“主机工业演出与动作电影级叙事的完美收官”。德雷克借助抓钩荡跃、峭壁攀爬、开车穿越马达加斯加与流畅潜行枪战交替推动剧情，在异国遗迹中兼具视效大片震撼与微表情细腻的对白张力。开放开车桥段略微放慢了线性节奏，后期攀爬略有重复，却极适合看重好莱坞探险故事的 3A 初体验者。",
  },
  "Red Dead Redemption 2": {
    title: "《荒野大镖客2》PC 版评测 10 分：西部世界的终极体验",
    source: "游民星空",
    url: "https://www.gamersky.com/review/201911/1236781.shtml",
    summary: "游民星空为本作给出 10 分满分，指出其在超高画质与更精细光影下进一步放大了 Rockstar 构建的生态奇迹：动物迁徙、天气泥泞、NPC 生活轨迹及营地细节真实得像一段活着的西部史。代价则是繁琐的慢节奏交互——给武器上油、拔皮做饭、骑马奔波与严格荣誉系统皆不服务于快餐爽感，唯独献给愿意静心体验亚瑟命运沉浮与别样人生的玩家。",
  },
  "The Witcher 3: Wild Hunt": {
    title: "《巫师3：狂猎》游民星空评测 9.5 分：来自华沙的魔幻史诗",
    source: "游民星空",
    url: "https://www.gamersky.com/review/201505/588970.shtml",
    summary: "评测给予 9.5 分盛赞《巫师3》重新定义了开放世界叙事深度：哪怕最小的一桩悬赏委托都不止于杀怪跑腿，而常在人情两难中迫使玩家做出没有非黑即白标准答案的抉择，连带“昆特牌”和两部资料片皆成就经典。剑术、法印与炼金相克结合难度档位灵活可调，虽马匹地形手感与早期打击动作偶有生涩，仍以扎实的文学魅力牢牢抓人。",
  },
  "Cyberpunk 2077": {
    title: "《赛博朋克 2077》IGN 评测 9 分：一个由玩家自己书写的故事",
    source: "IGN 中国",
    url: "https://www.ign.com.cn/sbpk2077game/30743/review/sai-bo-peng-ke-2077-ign-ping-ce-9-fen-yi-ge-you-wan-jia-zi-ji-shu-xie-de-gu-shi",
    summary: "IGN 评测肯定了夜之城令人窒息的立体密度、沉浸第一人称演出与堪称诚意的全中文俚语配音，更明确本作内核是极具深度的角色扮演而非纯突突突射击——从重甲义体狂战士、黑客骇入到外交潜行，对话抉择实打实改写支线命运。建议优先在 PC 或本世代主机搭配 2.0 大改版体验，上世代主机早期性能表现则相对较差。",
  },
  "Horizon Zero Dawn": {
    title: "《地平线：零之曙光》PC 版游民评测 9 分：荒野探险新体验",
    source: "游民星空",
    url: "https://www.gamersky.com/review/202008/1310338.shtml",
    summary: "游民星空给出 9 分评价，认为游戏将原始部落文明与精密仿生机械巨兽结合的世界观极具新意，追索人类文明衰落之谜的主线剧本抽丝剥茧、悬念十足。核心狩猎依靠弓箭瞄准装甲弱点、冻结/引爆燃料罐与陷阱绊索拆解部件，机制直观且对新手友好；只是支线清单与清据点略显公式化、近战方式偏少，看重题材与视觉景致的玩家值得一试。",
  },
  "Assassin's Creed Odyssey": {
    title: "《刺客信条：奥德赛》IGN US 详评译介",
    source: "机核 GCORES",
    url: "https://www.gcores.com/articles/102608",
    summary: "机核译介的 IGN 9.2 分详评指出，《奥德赛》是育碧系列向大地图 ARPG 转型的集大成之作：碧海白岛的古希腊群岛景观、壮丽爱琴海海战与多分支对话抉择赋予旅程强烈带入感，双主角中卡珊德拉尤为鲜明。战斗融合狂战士技能与暗杀套路十分爽快，不过等级压制推进要求刷足支线内容，且超凡战技已较少保留系列早期的传统刺客潜行韵味。",
  },
  "Ghost of Tsushima": {
    title: "评价《对马岛之魂》，“舒服”两字足矣",
    source: "机核 GCORES",
    url: "https://www.gcores.com/articles/126935",
    summary: "机核评测用一个“舒服”精准概括体验：游戏剔除满屏冗杂问号，改用清风指引路线、黄鸟和狐狸带路探秘，极简 UI 最大限度保留芒草红叶随风飞舞的剑戟电影画面感；冷兵器拼刀针对敌人兵种切换架势、精准完美格挡打击感极强。唯独部分 NPC 面部演出偶有僵硬且偏公式化的清据点流程后劲不足，对东方武士浪漫题材爱好者体验极佳。",
  },
  "The Last of Us Part I": {
    title: "IGN 中国《最后生还者 第一部》评测：9 分",
    source: "IGN 中国",
    url: "https://www.ign.com.cn/the-last-of-us-part-1/40440/review/ign-zhong-guo-zui-hou-sheng-huan-zhe-di-yi-bu-ping-ce-9-fen",
    summary: "IGN 中国给出 9 分评价，赞许顽皮狗按《第二部》次世代技术标准从头重塑光影细节、微表情动作与 DualSense 手柄细腻震动，大幅补全几十项视听与难度无障碍辅助，使其成为感受乔尔与艾莉末世旅途情感冲击的终极版本；缺点则是关卡结构完全忠于原版且取消了多人派系模式、全价定价偏高，更推荐未玩过原作的叙事向 3A 新人入手。",
  },
  "Forza Horizon 5": {
    title: "《极限竞速：地平线5》游民评测 9.8 分：黄沙弥漫的赛道之歌",
    source: "游民星空",
    url: "https://www.gamersky.com/review/202111/1435153.shtml",
    summary: "游民星空给出 9.8 分高度赞誉，认为墨西哥地图跨越活火山口、沙漠尘暴、古迹丛林与热带海岸的多元生态打造了系列视听天花板。玩法保留极广的兼容性：新手开启刹车辅助线、回溯倒带与自动挡即可轻松飞驰在满眼嘉年华庆典中，发烧友则可钻研数百辆名车精细改装调校；虽框架与前作延续性较强，无疑仍是入门竞速的零挫败首选。",
  },
  "Star Wars Jedi: Fallen Order": {
    title: "《星球大战 绝地：陨落的武士团》IGN 9 分：置之绝地而后生",
    source: "篝火营地",
    url: "https://gouhuo.qq.com/content/detail/0_20191115212047_E0OGiPIRC",
    summary: "篝火营地编译的 IGN 9 分评测指出重生工作室博采众长：结合类似《只狼》的光剑架势格挡与原力推拉、加上《神秘海域》式遗迹攀爬和《类银河城》随解锁能力回溯解锁的立体箱庭探索，完美还原 66 号密令后逃亡绝地武士的沉郁质感与萌宠 BD-1 陪伴感。部分三维地图引导略绕、多人混战锁定略生硬，但可调难度让轻度粉丝也能过足光剑瘾。",
  },
  "Dragon Age: Inquisition": {
    title: "《龙腾世纪：审判》游民星空评测 9.3 分：RPG 的新时代坐标",
    source: "游民星空",
    url: "https://www.gamersky.com/review/201411/491735.shtml",
    summary: "游民星空以 9.3 分盛赞本作是 BioWare 对古典深度美式 RPG 的成功重塑：玩家化身高位组织领袖“审判官”，在风貌壮阔的多个半开放区域里调度外交、攻城略地并与队友建立鲜活羁绊；战斗将即时砍杀动作与战术暂停俯瞰调度融于一体，体量近百小时颇具史诗气质。不足之处是前期“收集力量点解锁主线”略显凑数繁琐，需耐住初期慢节奏。",
  },
  "Overwatch": {
    title: "Overwatch Review",
    source: "IGN",
    url: "https://www.ign.com/articles/2016/05/28/overwatch-review",
    summary: "IGN 在 2016 年评测中称《守望先锋》是“多人团队射击设计上的奇观”。它打破传统枪械同质化格局，将鲜活鲜明的二十余位英雄按重装、突击、支援巧妙绑定于护送推车与占点目标，无论精准爆头的狙击手还是不靠枪法的辅助与近战盾卫，都能在围绕大招联动的团战瞬间找到无可替代的成就感，虽单人模式从缺、内容依赖长线运营，仍一举风靡全球。",
  },
  "The Legend of Zelda: Breath of the Wild": {
    title: "《塞尔达传说：荒野之息》评测 10 分：任地狱的天堂",
    source: "游民星空",
    url: "https://www.gamersky.com/review/201703/876937.shtml",
    summary: "游民星空赋予 10 分满分丰碑评价，指出其彻底颠覆堆砌任务问号的公式化沙盒套路：离开初始台地后玩家可即刻直面终极灾厄，或靠滑翔伞与攀爬翻越任意视觉所及的高山。万物遵循直观真实物理与化学交互规律，点草飞升、磁铁搭桥、雷雨引电杀敌带来指数级解谜脑洞；极简环境叙事在残破海拉鲁留下余韵悠长且毫无压迫感的纯粹冒险惊喜。",
  },
  "Sekiro: Shadows Die Twice": {
    title: "《只狼：影逝二度》：跨越那座山，成为独当一面的忍者",
    source: "机核 GCORES",
    url: "https://www.gcores.com/articles/139211",
    summary: "机核深度评测剖析了《只狼》彻底褪去“翻滚流”数值依赖、回归冷兵器剑戟“弹反打铁”精髓的设计跃迁：独臂忍者靠钩爪立体重塑潜行奇袭节奏，正面对刀时则依靠聆听金属铿锵节拍盯死对手招式、劈砍与看破，以积累架势槽一剑“忍杀”逆转死生。本作流派变通相对集中、极度考验耐心背板，一旦掌握节奏跨越难关的成就感无可匹敌。",
  },
  "The Last of Us Part II": {
    title: "《最后生还者：第二部》评测 10 分：顽皮狗的完美答卷",
    source: "游民星空",
    url: "https://www.gamersky.com/review/202006/1296138.shtml",
    summary: "游民星空从工业制作、视听细节与系统演进层面给出 10 分肯定：流畅匍匐伏击、敏锐敌人犬类协同 AI 与极度残酷的近身肉搏打造出极具压迫感的“宽线性”战场，环境光影与面部演出至今站在业界顶尖水准；全篇聚焦“暴力循环与仇恨代价”的双主角视角剧作虽激进撕裂且引发极深情感争议，依然凭借震撼的制作力度成为不可忽视的探讨焦点。",
  },
  "Elden Ring": {
    title: "《艾尔登法环》游民评测 9.8 分：宫崎英高再次跌上神坛",
    source: "游民星空",
    url: "https://www.gamersky.com/review/202202/1462432.shtml",
    summary: "游民星空给予 9.8 分评价，盛赞其毫无折损箱庭迷宫精妙密度与硬核受苦精髓，又将其成功嵌合到层次错落、全无箭头强制引导的交界地无缝奇幻世界。加入骑马立体漫游、跳跃防御反击、千变战灰流派以及灵活强大的召唤“骨灰”机制，令手残玩家也能凭探索升级绕路变强后回头通关，成功实现魂系作品“高难度但不刁难探索者”的破圈蜕变。",
  },
  "Astro Bot": {
    title: "《宇宙机器人》游民评测 9.2 分：美好的白月光",
    source: "游民星空",
    url: "https://www.gamersky.com/news/202409/1812367.shtml",
    summary: "游民星空给出 9.2 分称其如“电子游戏纯真白月光”般令人感动：整整 80 余关明快紧凑、摒弃冗余长剧情说教与无聊开放填图，借由时间减缓、吸水海绵变身与缩微探秘带来近乎每关一换的新奇创意；尤其对 PS5 手柄细腻颗粒触觉与扳机阻尼的巅峰调用搭配三百余位 PlayStation 历史彩蛋角色营救，在纯真欢乐中献给玩家一次毫不疲倦的假期派对。",
  },
  "Clair Obscur: Expedition 33": {
    title: "《光与影：33 号远征队》评测：9 分",
    source: "IGN 中国",
    url: "https://www.ign.com.cn/clair-obscur-expedition-33/53992/review/guang-yu-ying-33-hao-yuan-zheng-dui-ping-ce-9-fen-ign-zhong-guo",
    summary: "IGN 中国给予 9 分盛誉，形容这款法国新锐作品将法式美好时代艺术美学、凄美悬疑的“绘母倒计时”宿命剧情，与经典指令回合制战斗奇妙融合：玩家不仅能在海量符纹配装里构筑回合爆发流派，还须在敌方出招瞬间按下精确闪避与弹反反击，带来媲美动作游戏的紧张手心流体验；尽管部分数值与基础系统仍有初创团队略微粗粝之处，整体气质独一无二。",
  },
} satisfies Record<string, PickReview>;

const COUPLES: PickCollection = {
  slug: "couples",
  kind: "editorial",
  label: "情侣双人",
  title: "适合情侣的双人游戏",
    description: "编辑推荐，不是销量或评分榜。挑选标准是两个人能一起玩完、分工明确、吵架概率低；名次只代表我们建议的上手顺序。",
    updatedAt: "2026-11-18",
    items: [
      {
        rank: 1,
        name: "It Takes Two",
        zh: "双人成行",
        platforms: ["PC", "PS5", "PS4", "Xbox Series X|S", "Xbox One", "Switch", "Switch 2"],
        note: "全程强制双人合作，玩法每关一换，剧情和关卡都为两个人设计，是这类游戏里最稳的第一选择。",
        review: REVIEWS["It Takes Two"],
      },
      {
        rank: 2,
        name: "Split Fiction",
        zh: "双影奇境",
        platforms: ["PC", "PS5", "Xbox Series X|S"],
        note: "同一工作室的新作，科幻与奇幻两个世界来回切换，节奏更快，适合已经玩过《双人成行》的两个人。",
        review: REVIEWS["Split Fiction"],
      },
      {
        rank: 3,
        name: "Overcooked! 2",
        zh: "胡闹厨房2",
        platforms: ["PC", "PS5", "PS4", "Xbox Series X|S", "Xbox One", "Switch"],
        note: "分工做菜的经典派对合作，关卡短、失败成本低，适合边聊天边玩，也考验两个人的沟通。",
        review: REVIEWS["Overcooked! 2"],
      },
      {
        rank: 4,
        name: "Portal 2",
        zh: "传送门2",
        platforms: ["PC", "PS3", "Xbox 360"],
        note: "双人解谜的标杆，靠传送门互相配合，没有操作门槛，适合喜欢动脑而不是拼手速的组合。",
        review: REVIEWS["Portal 2"],
      },
      {
        rank: 5,
        name: "Unravel Two",
        zh: "毛线小精灵2",
        platforms: ["PC", "PS4", "Xbox One", "Switch"],
        note: "两只毛线小人被一根线连在一起，画面温柔、难度友好，适合想轻松通关的情侣。",
        review: REVIEWS["Unravel Two"],
      },
      {
        rank: 6,
        name: "A Way Out",
        zh: "逃出生天",
        platforms: ["PC", "PS4", "Xbox One"],
        note: "双人越狱题材，剧情驱动、操作简单，像一起看并演完一部犯罪电影。",
        review: REVIEWS["A Way Out"],
      },
      {
        rank: 7,
        name: "Stardew Valley",
        zh: "星露谷物语",
        platforms: ["PC", "PS5", "PS4", "Xbox Series X|S", "Xbox One", "Switch", "iOS", "Android"],
        note: "一起种田、钓鱼、下矿，没有时间压力，适合喜欢长期慢慢经营的两个人。",
        review: REVIEWS["Stardew Valley"],
      },
      {
        rank: 8,
        name: "Minecraft",
        zh: "我的世界",
        platforms: ["PC", "PS5", "PS4", "Xbox Series X|S", "Xbox One", "Switch", "iOS", "Android"],
        note: "共同造一个家的自由度最高，玩法全凭自己定，适合一人爱折腾、一人爱陪伴的组合。",
        review: REVIEWS["Minecraft"],
      },
      {
        rank: 9,
        name: "Cuphead",
        zh: "茶杯头",
        platforms: ["PC", "PS4", "Xbox One", "Switch"],
        note: "复古手绘风格的横版射击，双人模式难度高但成就感强，适合都愿意反复练习的玩家。",
        review: REVIEWS["Cuphead"],
      },
      {
        rank: 10,
        name: "Human: Fall Flat",
        zh: "人类一败涂地",
        platforms: ["PC", "PS5", "PS4", "Xbox Series X|S", "Xbox One", "Switch", "iOS", "Android"],
        note: "软体人物理闯关，操作笨拙反而好笑，输赢不重要，适合当轻松的睡前小游戏。",
        review: REVIEWS["Human: Fall Flat"],
      },
      {
        rank: 11,
        name: "Moving Out",
        zh: "胡闹搬家",
        platforms: ["PC", "PS4", "Xbox One", "Switch"],
        note: "一起搬家具的物理喜剧，和《胡闹厨房》同类的吵吵闹闹，关卡更短更适合碎片时间。",
        review: REVIEWS["Moving Out"],
      },
      {
        rank: 12,
        name: "Baldur's Gate 3",
        zh: "博德之门3",
        platforms: ["PC", "PS5", "Xbox Series X|S", "macOS"],
        note: "如果两个人都喜欢剧情和角色扮演，可以一起开一局长线跑团，选择多、代入感强，适合慢慢玩上几十小时。",
        review: REVIEWS["Baldur's Gate 3"],
      },
    ],
};

const KIDS_SWITCH: PickCollection = {
  slug: "kids-switch",
  kind: "editorial",
  label: "儿童 Switch",
  title: "适合小朋友的 Switch 游戏",
    description: "编辑推荐，不是销量或评分榜。以操作简单、画面友好、可以家长陪玩为标准，按建议入手的先后排序。",
    updatedAt: "2026-11-18",
    items: [
      {
        rank: 1,
        name: "Super Mario Odyssey",
        zh: "超级马力欧：奥德赛",
        platforms: ["Switch"],
        note: "3D 马力欧的入门作，附身玩法直观，双人模式可以让家长控制帽子协助，难度对小朋友友好。",
        review: REVIEWS["Super Mario Odyssey"],
      },
      {
        rank: 2,
        name: "Mario Kart 8 Deluxe",
        zh: "马力欧卡丁车8 豪华版",
        platforms: ["Switch"],
        note: "有自动加速和转向辅助，最小的孩子也能跑完一圈；一台机器四人分屏，适合全家一起玩。",
        review: REVIEWS["Mario Kart 8 Deluxe"],
      },
      {
        rank: 3,
        name: "Animal Crossing: New Horizons",
        zh: "集合啦！动物森友会",
        platforms: ["Switch"],
        note: "没有失败和倒计时，钓鱼、抓虫、布置小岛，节奏慢，适合当作每天十分钟的放松时间。",
        review: REVIEWS["Animal Crossing: New Horizons"],
      },
      {
        rank: 4,
        name: "Kirby and the Forgotten Land",
        zh: "星之卡比 探索发现",
        platforms: ["Switch"],
        note: "卡比可以吸收能力变身，关卡短、容错高，双人模式让家长当帮手，是很好的第一款 3D 平台游戏。",
        review: REVIEWS["Kirby and the Forgotten Land"],
      },
      {
        rank: 5,
        name: "Super Mario Bros. Wonder",
        zh: "超级马力欧兄弟 惊奇",
        platforms: ["Switch"],
        note: "横版马力欧的最新作，选耀西或偷天兔基本不会死，四人同屏，适合兄弟姐妹一起过关。",
        review: REVIEWS["Super Mario Bros. Wonder"],
      },
      {
        rank: 6,
        name: "Super Mario 3D World + Bowser's Fury",
        zh: "超级马力欧 3D 世界 + 狂怒世界",
        platforms: ["Switch"],
        note: "3D 关卡加合作模式，节奏比《奥德赛》更线性，四个人一起玩热闹又不至于迷路。",
        review: REVIEWS["Super Mario 3D World + Bowser's Fury"],
      },
      {
        rank: 7,
        name: "Pokémon Scarlet / Violet",
        zh: "宝可梦 朱／紫",
        platforms: ["Switch"],
        note: "开放世界抓宝可梦，收集和养成的驱动力强；可以和朋友联机交换，适合已经能独立阅读的孩子。",
        review: REVIEWS["Pokémon Scarlet / Violet"],
      },
      {
        rank: 8,
        name: "Mario Party Superstars",
        zh: "马力欧派对 超级巨星",
        platforms: ["Switch"],
        note: "一盘棋加几十个小游戏，规则简单、回合短，是家庭聚会时最容易让小朋友笑出声的选择。",
        review: REVIEWS["Mario Party Superstars"],
      },
      {
        rank: 9,
        name: "Yoshi's Crafted World",
        zh: "耀西的手工世界",
        platforms: ["Switch"],
        note: "纸艺风格横版闯关，可以两人合作，难度低、音乐温柔，适合学龄前到小学低年级。",
        review: REVIEWS["Yoshi's Crafted World"],
      },
      {
        rank: 10,
        name: "Captain Toad: Treasure Tracker",
        zh: "蘑菇队长：宝藏追踪",
        platforms: ["Switch"],
        note: "以观察和转视角为主的小体量解谜，不需要快速反应，适合亲子轮流想关卡。",
        review: REVIEWS["Captain Toad: Treasure Tracker"],
      },
      {
        rank: 11,
        name: "New Super Mario Bros. U Deluxe",
        zh: "新超级马力欧兄弟U 豪华版",
        platforms: ["Switch"],
        note: "经典 2D 马力欧合集，关卡多、可四人同玩；选偷天兔可以大幅降低难度，适合当作长期备选。",
        review: REVIEWS["New Super Mario Bros. U Deluxe"],
      },
      {
        rank: 12,
        name: "Ring Fit Adventure",
        zh: "健身环大冒险",
        platforms: ["Switch"],
        note: "把运动做成闯关，强度可调，适合精力旺盛的小朋友放电，家长也能一起练。",
        review: REVIEWS["Ring Fit Adventure"],
      },
    ],
};

const AAA_STARTERS: PickCollection = {
  slug: "aaa-starters",
  kind: "editorial",
  label: "3A 入门",
  title: "值得一玩的 3A 入门作",
    description: "编辑推荐，不是销量或评分榜。面向第一次认真玩大制作的人，优先选画面好、引导清楚、难度可调的作品，按上手顺序排序。",
    updatedAt: "2026-11-18",
    items: [
      {
        rank: 1,
        name: "Marvel's Spider-Man Remastered",
        zh: "漫威蜘蛛侠 重制版",
        platforms: ["PC", "PS5"],
        note: "摆荡手感几乎零门槛，演出像大片，战斗可以调难度，是最容易让人感到“3A 值回票价”的一款。",
        review: REVIEWS["Marvel's Spider-Man Remastered"],
      },
      {
        rank: 2,
        name: "God of War",
        zh: "战神",
        platforms: ["PC", "PS5", "PS4"],
        note: "一镜到底的叙事和扎实的打击感，主线清晰、地图不绕，适合作为动作冒险的第一课。",
        review: REVIEWS["God of War"],
      },
      {
        rank: 3,
        name: "Uncharted 4: A Thief's End",
        zh: "神秘海域4：盗贼末路",
        platforms: ["PC", "PS5", "PS4"],
        note: "攀爬、解谜、枪战轮换着来，节奏像电影，操作压力小，适合想先看故事的人。",
        review: REVIEWS["Uncharted 4: A Thief's End"],
      },
      {
        rank: 4,
        name: "Red Dead Redemption 2",
        zh: "荒野大镖客：救赎2",
        platforms: ["PC", "PS4", "Xbox One"],
        note: "开放世界的细节和氛围仍是标杆，节奏慢、需要耐心，但一旦进入就很难出来。",
        review: REVIEWS["Red Dead Redemption 2"],
      },
      {
        rank: 5,
        name: "The Witcher 3: Wild Hunt",
        zh: "巫师3：狂猎",
        platforms: ["PC", "PS5", "PS4", "Xbox Series X|S", "Xbox One", "Switch"],
        note: "支线写得比很多主线还好，难度可调，适合喜欢剧情和选择的玩家；Switch 版也能随身玩。",
        review: REVIEWS["The Witcher 3: Wild Hunt"],
      },
      {
        rank: 6,
        name: "Cyberpunk 2077",
        zh: "赛博朋克2077",
        platforms: ["PC", "PS5", "Xbox Series X|S"],
        note: "夜之城的密度和美术独一份，第一人称沉浸感强，适合喜欢科幻和角色扮演的人。",
        review: REVIEWS["Cyberpunk 2077"],
      },
      {
        rank: 7,
        name: "Horizon Zero Dawn",
        zh: "地平线：零之曙光",
        platforms: ["PC", "PS5", "PS4"],
        note: "机械兽狩猎的核心循环清楚，潜行和弓箭对新手友好，世界观设定也很抓人。",
        review: REVIEWS["Horizon Zero Dawn"],
      },
      {
        rank: 8,
        name: "Assassin's Creed Odyssey",
        zh: "刺客信条：奥德赛",
        platforms: ["PC", "PS4", "Xbox One"],
        note: "古希腊大地图、海战和对话选择都有，内容量大、打法自由，适合想一款玩很久的人。",
        review: REVIEWS["Assassin's Creed Odyssey"],
      },
      {
        rank: 9,
        name: "Ghost of Tsushima",
        zh: "对马岛之魂",
        platforms: ["PC", "PS5", "PS4"],
        note: "画面和美术极强，战斗可以走潜行也可以正面拼刀，指引用风代替小地图，体验很顺。",
        review: REVIEWS["Ghost of Tsushima"],
      },
      {
        rank: 10,
        name: "The Last of Us Part I",
        zh: "最后生还者 第一部",
        platforms: ["PC", "PS5"],
        note: "线性叙事、资源紧张，重制版操作和画面都现代；故事沉重，适合能接受压抑题材的玩家。",
        review: REVIEWS["The Last of Us Part I"],
      },
      {
        rank: 11,
        name: "Forza Horizon 5",
        zh: "极限竞速：地平线5",
        platforms: ["PC", "Xbox Series X|S", "Xbox One"],
        note: "开放式赛车，辅助线齐全、撞了也能继续开，是竞速类里最容易上手的一款。",
        review: REVIEWS["Forza Horizon 5"],
      },
      {
        rank: 12,
        name: "Star Wars Jedi: Fallen Order",
        zh: "星球大战 绝地：陨落的武士团",
        platforms: ["PC", "PS5", "PS4", "Xbox Series X|S", "Xbox One"],
        note: "光剑动作加轻度类魂地图，难度可调，星战氛围足，适合想试试动作游戏的新手。",
        review: REVIEWS["Star Wars Jedi: Fallen Order"],
      },
    ],
};

const TGA_GAME_OF_THE_YEAR: PickCollection = {
  slug: "tga-game-of-the-year",
  kind: "tga",
  label: "TGA 年度",
  title: "历年 TGA 年度游戏必玩推荐（2014–2025）",
    description: "整理 The Game Awards 自 2014 年创办以来的历届年度游戏获奖作与其余提名，为每届年度桂冠配上权威深度评测简述与原文入口，方便按年份补课必玩经典。",
    sourceUrl: "https://en.wikipedia.org/wiki/The_Game_Award_for_Game_of_the_Year",
    updatedAt: "2026-11-18",
    years: [
      {
        year: 2014,
        winner: "Dragon Age: Inquisition",
        winnerZh: "龙腾世纪：审判",
        review: REVIEWS["Dragon Age: Inquisition"],
        nominees: [
          { name: "Bayonetta 2", zh: "猎天使魔女2" },
          { name: "Dark Souls II", zh: "黑暗之魂2" },
          { name: "Hearthstone", zh: "炉石传说" },
          { name: "Middle-earth: Shadow of Mordor", zh: "中土世界：暗影魔多" },
        ],
        sourceUrl: "https://en.wikipedia.org/wiki/The_Game_Awards_2014",
      },
      {
        year: 2015,
        winner: "The Witcher 3: Wild Hunt",
        winnerZh: "巫师3：狂猎",
        review: REVIEWS["The Witcher 3: Wild Hunt"],
        nominees: [
          { name: "Bloodborne", zh: "血源诅咒" },
          { name: "Fallout 4", zh: "辐射4" },
          { name: "Metal Gear Solid V: The Phantom Pain", zh: "合金装备5：幻痛" },
          { name: "Super Mario Maker", zh: "超级马力欧制造" },
        ],
        sourceUrl: "https://en.wikipedia.org/wiki/The_Game_Awards_2015",
      },
      {
        year: 2016,
        winner: "Overwatch",
        winnerZh: "守望先锋",
        review: REVIEWS["Overwatch"],
        nominees: [
          { name: "Doom", zh: "毁灭战士" },
          { name: "Inside", zh: "INSIDE" },
          { name: "Titanfall 2", zh: "泰坦陨落2" },
          { name: "Uncharted 4: A Thief's End", zh: "神秘海域4：盗贼末路" },
        ],
        sourceUrl: "https://en.wikipedia.org/wiki/The_Game_Awards_2016",
      },
      {
        year: 2017,
        winner: "The Legend of Zelda: Breath of the Wild",
        winnerZh: "塞尔达传说：旷野之息",
        review: REVIEWS["The Legend of Zelda: Breath of the Wild"],
        nominees: [
          { name: "Horizon Zero Dawn", zh: "地平线：零之曙光" },
          { name: "Persona 5", zh: "女神异闻录5" },
          { name: "PlayerUnknown's Battlegrounds", zh: "绝地求生" },
          { name: "Super Mario Odyssey", zh: "超级马力欧：奥德赛" },
        ],
        sourceUrl: "https://en.wikipedia.org/wiki/The_Game_Awards_2017",
      },
      {
        year: 2018,
        winner: "God of War",
        winnerZh: "战神",
        review: REVIEWS["God of War"],
        nominees: [
          { name: "Assassin's Creed Odyssey", zh: "刺客信条：奥德赛" },
          { name: "Celeste", zh: "蔚蓝" },
          { name: "Marvel's Spider-Man", zh: "漫威蜘蛛侠" },
          { name: "Monster Hunter: World", zh: "怪物猎人：世界" },
          { name: "Red Dead Redemption 2", zh: "荒野大镖客：救赎2" },
        ],
        sourceUrl: "https://en.wikipedia.org/wiki/The_Game_Awards_2018",
      },
      {
        year: 2019,
        winner: "Sekiro: Shadows Die Twice",
        winnerZh: "只狼：影逝二度",
        review: REVIEWS["Sekiro: Shadows Die Twice"],
        nominees: [
          { name: "Control", zh: "控制" },
          { name: "Death Stranding", zh: "死亡搁浅" },
          { name: "Resident Evil 2", zh: "生化危机2 重制版" },
          { name: "Super Smash Bros. Ultimate", zh: "任天堂明星大乱斗 特别版" },
          { name: "The Outer Worlds", zh: "天外世界" },
        ],
        sourceUrl: "https://en.wikipedia.org/wiki/The_Game_Awards_2019",
      },
      {
        year: 2020,
        winner: "The Last of Us Part II",
        winnerZh: "最后生还者 第二部",
        review: REVIEWS["The Last of Us Part II"],
        nominees: [
          { name: "Animal Crossing: New Horizons", zh: "集合啦！动物森友会" },
          { name: "Doom Eternal", zh: "毁灭战士：永恒" },
          { name: "Final Fantasy VII Remake", zh: "最终幻想7 重制版" },
          { name: "Ghost of Tsushima", zh: "对马岛之魂" },
          { name: "Hades", zh: "哈迪斯" },
        ],
        sourceUrl: "https://en.wikipedia.org/wiki/The_Game_Awards_2020",
      },
      {
        year: 2021,
        winner: "It Takes Two",
        winnerZh: "双人成行",
        review: REVIEWS["It Takes Two"],
        nominees: [
          { name: "Deathloop", zh: "死亡循环" },
          { name: "Metroid Dread", zh: "密特罗德 生存恐惧" },
          { name: "Psychonauts 2", zh: "脑航员2" },
          { name: "Ratchet & Clank: Rift Apart", zh: "瑞奇与叮当：时空跳转" },
          { name: "Resident Evil Village", zh: "生化危机8：村庄" },
        ],
        sourceUrl: "https://en.wikipedia.org/wiki/The_Game_Awards_2021",
      },
      {
        year: 2022,
        winner: "Elden Ring",
        winnerZh: "艾尔登法环",
        review: REVIEWS["Elden Ring"],
        nominees: [
          { name: "A Plague Tale: Requiem", zh: "瘟疫传说：安魂曲" },
          { name: "God of War Ragnarök", zh: "战神：诸神黄昏" },
          { name: "Horizon Forbidden West", zh: "地平线：西之绝境" },
          { name: "Stray", zh: "迷失" },
          { name: "Xenoblade Chronicles 3", zh: "异度神剑3" },
        ],
        sourceUrl: "https://en.wikipedia.org/wiki/The_Game_Awards_2022",
      },
      {
        year: 2023,
        winner: "Baldur's Gate 3",
        winnerZh: "博德之门3",
        review: REVIEWS["Baldur's Gate 3"],
        nominees: [
          { name: "Alan Wake 2", zh: "心灵杀手2" },
          { name: "Marvel's Spider-Man 2", zh: "漫威蜘蛛侠2" },
          { name: "Resident Evil 4", zh: "生化危机4 重制版" },
          { name: "Super Mario Bros. Wonder", zh: "超级马力欧兄弟 惊奇" },
          { name: "The Legend of Zelda: Tears of the Kingdom", zh: "塞尔达传说：王国之泪" },
        ],
        sourceUrl: "https://en.wikipedia.org/wiki/The_Game_Awards_2023",
      },
      {
        year: 2024,
        winner: "Astro Bot",
        winnerZh: "宇宙机器人",
        review: REVIEWS["Astro Bot"],
        nominees: [
          { name: "Balatro", zh: "小丑牌" },
          { name: "Black Myth: Wukong", zh: "黑神话：悟空" },
          { name: "Elden Ring Shadow of the Erdtree", zh: "艾尔登法环：黄金树幽影" },
          { name: "Final Fantasy VII Rebirth", zh: "最终幻想7 重生" },
          { name: "Metaphor: ReFantazio", zh: "暗喻幻想：ReFantazio" },
        ],
        sourceUrl: "https://en.wikipedia.org/wiki/The_Game_Awards_2024",
      },
      {
        year: 2025,
        winner: "Clair Obscur: Expedition 33",
        winnerZh: "光与影：33号远征队",
        review: REVIEWS["Clair Obscur: Expedition 33"],
        nominees: [
          { name: "Death Stranding 2: On the Beach", zh: "死亡搁浅2：冥滩之上" },
          { name: "Donkey Kong Bananza", zh: "咚奇刚 蕉力全开" },
          { name: "Hades II", zh: "哈迪斯2" },
          { name: "Hollow Knight: Silksong", zh: "空洞骑士：丝之歌" },
          { name: "Kingdom Come: Deliverance II", zh: "天国：拯救2" },
        ],
        sourceUrl: "https://en.wikipedia.org/wiki/The_Game_Awards_2025",
      },
    ],
};

export const PICKS: readonly PickCollection[] = [TGA_GAME_OF_THE_YEAR, AAA_STARTERS, COUPLES, KIDS_SWITCH];

export function pickBySlug(slug: string): PickCollection | null {
  return PICKS.find((entry) => entry.slug === slug) ?? null;
}
