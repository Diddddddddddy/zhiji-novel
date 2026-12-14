import { readFileSync, writeFileSync } from "node:fs";

const session = JSON.parse(readFileSync(".tmp/authoring-session.json", "utf8"));
const headers = { Authorization: "Bearer " + session.sessionId, "Content-Type": "application/json" };
const base = "http://127.0.0.1:8798";
const projectId = "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306";
const branchId = "br-ce1f6f9f-5e1b-431a-82b0-c4701f2bd156";
const scope = { projectId, branchId };

async function command(payload, timeout = 180000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(base + "/api/commands", {
      method: "POST", headers,
      body: JSON.stringify({ commandId: crypto.randomUUID(), timestamp: Date.now(), payload }),
      signal: controller.signal
    });
    return await response.json();
  } finally { clearTimeout(timer); }
}
async function query(payload) {
  const response = await fetch(base + "/api/queries", {
    method: "POST", headers,
    body: JSON.stringify({ queryId: crypto.randomUUID(), timestamp: Date.now(), payload })
  });
  return await response.json();
}

const currentPlan = (await query({ query: "PLAN_CURRENT_GET", scope })).data;
const currentDesign = (await query({ query: "DESIGN_CURRENT_GET", scope })).data;
if (!currentPlan || !currentDesign) throw new Error("CURRENT_REVISION_MISSING");

const volume2to6 = [
  { id: "vol-02", bookId: "book-contract-main", volumeNumber: 2, title: "第二卷 黑潮·语法（暂名）", theme: "知识不等于理解；能改规则不等于有权改规则。", entryCondition: "队伍越过封锁线，进入线内秩序；黑潮的行动边界开始显现。", exitCondition: "主角第一次拆解魔法语法并创造/改良法术，同时失去教他理解的人；世界在没有结算的情况下结束。", milestones: ["封锁线内不是安全区", "魔法语法被拆解", "第一次创造/改良", "导师/理解者之死", "黑潮无结算结束"], targetChapterRange: { start: 31, end: 60 }, hardConstraints: [{ id: "hc-vol2-01", text: "本卷才允许出现魔法语法；卷一只能出现失效与异常。" }, { id: "hc-vol2-02", text: "世界结束不得给予传统结算、主神或通关解释。" }] },
  { id: "vol-03", bookId: "book-contract-main", volumeNumber: 3, title: "第三卷 丧尸·概率（暂名）", theme: "只有67%把握时，你有没有资格决定一个人是不是人。", entryCondition: "第二世界醒来；文明以另一种灾害形态崩溃。", exitCondition: "主角亲手做出67%决定并承担死亡；确认自己的记忆结构异常。", milestones: ["第二世界规则切换", "概率不能代替责任", "记忆结构异常", "确认世界可被观察"], targetChapterRange: { start: 61, end: 100 }, hardConstraints: [{ id: "hc-vol3-01", text: "类型切换的连续性只能来自主角的学习方式，不靠世界观解释。" }] },
  { id: "vol-04", bookId: "book-contract-main", volumeNumber: 4, title: "第四卷 连续性（暂名）", theme: "如果记忆可以复制，哪个我才是我。", entryCondition: "第三世界结束；主角开始观察自己的思维禁区。", exitCondition: "遇到同语言的他者/fork；必须选择让哪一个继续存在。", milestones: ["元认知", "副本/他者", "选择继续存在者"], targetChapterRange: { start: 101, end: 140 }, hardConstraints: [{ id: "hc-vol4-01", text: "第三世界皮肤只锁命题装置，不锁完整世界观。" }] },
  { id: "vol-05", bookId: "book-contract-main", volumeNumber: 5, title: "第五卷 最终实验世界（暂名）", theme: "自由：知道自己被塑造成这样之后，下一步选什么。", entryCondition: "主角确认世界是人工构造。", exitCondition: "权限回收、越狱式突破，现实身体第一次接入；实验舱苏醒。", milestones: ["模拟确认", "权限回收", "现实身体接入", "实验舱苏醒"], targetChapterRange: { start: 141, end: 180 }, hardConstraints: [{ id: "hc-vol5-01", text: "突破不是打赢Boss，而是获得对自己与环境的权限。" }] },
  { id: "vol-06", bookId: "book-contract-main", volumeNumber: 6, title: "第六卷 现实（暂名，仅骨架）", theme: "我站在哪一边。", entryCondition: "现实身体接入；研究员与另一个自己出现。", exitCondition: "不锁定最终结局。", milestones: ["研究员", "另一个自己", "现实文明转折"], targetChapterRange: { start: 181, end: 220 }, hardConstraints: [{ id: "hc-vol6-01", text: "只保留骨架，不锁最终现实篇结局。" }] }
];

const newPlotNodes = [
  { id: "pn-14", arcId: "arc-party", title: "错误结算与具体死亡", intent: "把第20章误判的代价落到一个具体的人，并让信任不可恢复。", preconditions: ["pn-10"], expectedEffects: ["关键退路被主角自己拆掉", "具体角色死亡", "队伍分裂"], requiredOutcomes: ["死亡直接源于主角的判断", "没有和解"], forbiddenOutcomes: ["用运气解释死亡"], dependencies: ["pn-10"], unlocks: ["pn-15"] },
  { id: "pn-15", arcId: "arc-ability", title: "不看词条的人", intent: "让主角失去最依赖的工具，证明问题不是工具而是决策权。", preconditions: ["pn-14"], expectedEffects: ["主角主动停用词条", "犯更愚蠢的错误"], requiredOutcomes: ["承认问题在自身"], forbiddenOutcomes: ["停用后反而更强"], dependencies: ["pn-14"], unlocks: ["pn-16"] },
  { id: "pn-16", arcId: "arc-mystery", title: "自己不在索引里", intent: "给出主角身份第一层异常，并同时给读者一个可接受的假解释。", preconditions: ["pn-15"], expectedEffects: ["词条对自身无输出", "他人确认异常", "主角解释为自己不是这个世界的人"], requiredOutcomes: ["读者获得异常但接受假解释"], forbiddenOutcomes: ["在本卷揭示AI/实验/模拟"], dependencies: ["pn-15"], unlocks: ["pn-17"] },
  { id: "pn-17", arcId: "arc-crossing", title: "封锁线与资格", intent: "把地理目标换成人的目标：谁有资格进入安全区。", preconditions: ["pn-16"], expectedEffects: ["抵达封锁线", "名单/检疫/交易", "有人留下换名额"], requiredOutcomes: ["目标从到达变成资格"], forbiddenOutcomes: ["简单打穿封锁线"], dependencies: ["pn-16"], unlocks: ["pn-18"] },
  { id: "pn-18", arcId: "arc-crossing", title: "越线与安全区证伪", intent: "让第一阶段目标兑现但被证伪，安全区不是安全。", preconditions: ["pn-17"], expectedEffects: ["越过封锁线", "线内是另一种秩序", "队伍最终形态"], requiredOutcomes: ["目标兑现但意义被推翻"], forbiddenOutcomes: ["线内是温暖收容所"], dependencies: ["pn-17"], unlocks: ["pn-19"] },
  { id: "pn-19", arcId: "arc-mystery", title: "直线异常", intent: "用不解释的世界级异常作为卷一最后一钩。", preconditions: ["pn-18"], expectedEffects: ["黑潮止于直线", "直线开始移动"], requiredOutcomes: ["读者不安但无需设定解释"], forbiddenOutcomes: ["解释直线成因"], dependencies: ["pn-18"], unlocks: [] },
  { id: "pn-20", arcId: "arc-escape-main", title: "第一卷收束与推测", intent: "完成人格命题的正面兑现、词条语言变化和队伍定型。", preconditions: ["pn-19"], expectedEffects: ["主角为非最优选择付代价", "词条改为推测句式", "失去者名字被记下"], requiredOutcomes: ["第一卷可独立阅读"], forbiddenOutcomes: ["全员和解", "下一卷靠设定解释开场"], dependencies: ["pn-19"], unlocks: [] }
];

const newChapters = [
  { id: "ch-21", chapterNumber: 21, primaryArcId: "arc-party", supportingArcIds: ["arc-escape-main", "arc-ability"], plotNodeIds: ["pn-14"], chapterGoal: "让第20章的误判变成修不回来的错误。", progressionAmount: 0.78, scenes: [
    { beat: 1, summary: "错误在现场爆开：他按旧样本判断的路线/分配失效，想修正时发现关键资源已被自己先前的命令占死——桥、信号、时间或退路，至少一项是他亲手拆掉的。", conflict: "想修正 vs 修正路径已被自己封死", change: "不可逆性来自他的决策，不是运气", characterKnowledge: "主角：第一次意识到‘做决定’和‘说判断’不是一回事" },
    { beat: 2, summary: "他试图用词条重新算一遍，词条给出一串互相矛盾的概率；队伍第一次不听他的第二道命令。", conflict: "他还在解释 vs 队伍已经不再照做", change: "指挥权出现真空", characterKnowledge: "队伍：开始怀疑他的‘看见’；主角：第一次不敢再开口" },
    { beat: 3, summary: "远处传来一个熟悉的、不该出现的声音，把清算推迟到下一章。", conflict: "必须去确认 vs 队伍已经散了一半", change: "错误暂时无法结算，悬在所有人头上", characterKnowledge: "无人知道那声音意味着什么" }
  ], stoppingPoint: "那个声音又响了一次——这次更近。" },
  { id: "ch-22", chapterNumber: 22, primaryArcId: "arc-party", supportingArcIds: ["arc-escape-main"], plotNodeIds: ["pn-14"], chapterGoal: "把代价落到具体的人，并让信任永久关闭。", progressionAmount: 0.80, scenes: [
    { beat: 1, summary: "他们找到被派到错误位置的人；小满（16岁，脚程慢，想去安全区找姐姐）已经死了，死法直接对应主角第19-20章的分配。", conflict: "必须面对尸体 vs 必须继续走", change: "死亡有名字，不能再用‘代价’概括", characterKnowledge: "主角：知道自己把一个具体的人放到了不会回来的位置" },
    { beat: 2, summary: "队伍当场分裂：有人要折返，有人要埋人，有人一句话不说；没有人说‘我原谅你’。", conflict: "三种处理方式 vs 只有一点时间", change: "信任永久关闭，队伍第一次出现‘不跟他走’的人", characterKnowledge: "众人：知道他判断会错，也知道他愿意承担，但不愿再拿命试" },
    { beat: 3, summary: "主角亲手埋了小满，记下名字；幸存者开始一字一句记录他说的话。", conflict: "记录是信任还是证据", change: "他说话从此被当作可追责的记录", characterKnowledge: "主角：第一次感到语言本身有重量" }
  ], stoppingPoint: "‘你继续说，我记着。’——说话的人没有抬头。" },
  { id: "ch-23", chapterNumber: 23, primaryArcId: "arc-party", supportingArcIds: ["arc-mystery"], plotNodeIds: ["pn-14"], chapterGoal: "内部清算并改变决策机制。", progressionAmount: 0.82, scenes: [
    { beat: 1, summary: "‘你凭什么替我们决定’被当面问出；他试图用概率回答，发现没人再接受概率作为理由。", conflict: "解释 vs 对方要的是人话", change: "他无法再用‘最优解’为自己辩护", characterKnowledge: "主角：第一次发现概率不能回答责任" },
    { beat: 2, summary: "务实主义者要求分权或分道；主角主动交出一部分决定权，建立投票/否决规则——规则是他自己提的。", conflict: "交出权力 vs 队伍可能因此死得更快", change: "决策机制从‘他说了算’变成‘他有一票’", characterKnowledge: "队伍：第一次拥有能阻止他的机制" },
    { beat: 3, summary: "轮到他做决定时，他不敢再看词条；词条还在，但他先看人。", conflict: "依赖工具 vs 面对人", change: "他第一次把‘人’放在‘信息’前面", characterKnowledge: "主角：知道自己必须重新定义自己提供的是什么" }
  ], stoppingPoint: "他把手从眼前的空气里收回来——那里本该浮出字。" },
  { id: "ch-24", chapterNumber: 24, primaryArcId: "arc-ability", supportingArcIds: ["arc-party"], plotNodeIds: ["pn-15"], chapterGoal: "让主角主动停用词条，并证明问题不在工具。", progressionAmount: 0.84, scenes: [
    { beat: 1, summary: "他强迫自己一整章不看词条，只靠普通观察做判断；结果犯了一个更愚蠢、更普通的错。", conflict: "想证明不靠词条也能负责 vs 普通判断同样会错", change: "承认问题不是词条，是他怎么用它", characterKnowledge: "主角：第一次不再把错误归因于工具" },
    { beat: 2, summary: "队伍里有人因为他‘不看’而受伤/损失；他没有再用‘我早说过’保护自己。", conflict: "承认错误 vs 维持权威", change: "他第一次当众承认‘这是我判断错了’", characterKnowledge: "众人：开始把他当人，而不是会出答案的东西" },
    { beat: 3, summary: "他试着看自己——词条没有任何输出，连错误分类都没有。", conflict: "想知道自己是什么 vs 工具对自己完全沉默", change: "‘自己不在索引里’成为可感知的异常", characterKnowledge: "主角：把空白解释成‘我不是这个世界的人’" }
  ], stoppingPoint: "他盯着自己的手，像盯着一件没有标签的器物。" },
  { id: "ch-25", chapterNumber: 25, primaryArcId: "arc-mystery", supportingArcIds: ["arc-party"], plotNodeIds: ["pn-16"], chapterGoal: "让主角身份第一层异常落地，同时给读者一个可接受的假解释。", progressionAmount: 0.86, scenes: [
    { beat: 1, summary: "主角请可信的人替自己确认：对方看他也是一片空白/无法归类；词条对自身、对镜像、对名字都没有输出。", conflict: "想被确认存在 vs 所有索引都没有他", change: "读者明确知道：他不在这套索引里", characterKnowledge: "主角：第一次确定‘我无法被这个世界读取’" },
    { beat: 2, summary: "他给出假解释——‘我不是这个世界的人，所以这里没有我的词条’；队伍接受了这个解释，因为它比真相更简单。", conflict: "说真话 vs 给一个大家能活的解释", change: "异常被暂时解释掉，但读者记得", characterKnowledge: "众人：接受‘外来者’解释；主角：自己也不完全信" },
    { beat: 3, summary: "本地搭档补了一句：‘可你也不是外面来的。’——不是揭穿，是她观察到的矛盾。", conflict: "外来者解释 vs 细节对不上", change: "假解释出现第一道裂缝", characterKnowledge: "搭档：开始怀疑他的来历；主角：第一次害怕自己的记忆" }
  ], stoppingPoint: "‘那你记得你妈长什么样吗？’——他答得很快，快得像背过。" },
  { id: "ch-26", chapterNumber: 26, primaryArcId: "arc-crossing", supportingArcIds: ["arc-escape-main"], plotNodeIds: ["pn-17"], chapterGoal: "抵达封锁线，并把目标从地理目标换成资格问题。", progressionAmount: 0.88, scenes: [
    { beat: 1, summary: "封锁线不是墙，是检疫、焚烧、名单、拒绝；他们看见有人被挡在外面，也看见有人用钱/身份进去。", conflict: "到了 vs 进不去", change: "‘抵达安全区’这个目标第一次失去意义", characterKnowledge: "众人：知道门在，但门不为他们开" },
    { beat: 2, summary: "名单上没有他们任何一个人；主角试图用词条算‘谁最可能通过’，算出的结果让队伍沉默。", conflict: "算得出谁最可能 vs 算不出谁应该", change: "队伍开始互相打量，资格变成内部问题", characterKnowledge: "主角：第一次厌恶自己算出的答案" },
    { beat: 3, summary: "检疫官要求担保/身份/献出某物；主角第一次做‘不用词条’的决定，或用了并厌恶自己。", conflict: "用能力换名额 vs 不用能力保人", change: "他做了一个无法用概率辩护的选择", characterKnowledge: "主角：开始把‘我选’与‘我算’分开" }
  ], stoppingPoint: "检疫官抬头看他：‘你家乡在哪？父母叫什么？’" },
  { id: "ch-27", chapterNumber: 27, primaryArcId: "arc-crossing", supportingArcIds: ["arc-mystery"], plotNodeIds: ["pn-17"], chapterGoal: "把身份异常与越线资格压到同一个人身上。", progressionAmount: 0.91, scenes: [
    { beat: 1, summary: "主角对答如流地说出家乡、父母、学校、童年细节——流畅得不像失忆者，然后自己愣住：他‘记得’，却没有任何具体画面/气味/声音。", conflict: "能背出身份 vs 无法真正回忆", change: "身份异常从‘词条看不见’升级为‘记忆只有目录没有内容’", characterKnowledge: "主角：第一次怀疑自己的过去是资料而不是经历" },
    { beat: 2, summary: "检疫官/搭档注意到他的停顿；他用‘路上太累’遮过去，但搭档没有再追问。", conflict: "遮掩 vs 被看见", change: "搭档从怀疑转为保护，但保护里带着怜悯", characterKnowledge: "搭档：知道他有问题，选择先不揭穿" },
    { beat: 3, summary: "他用自己的名额/担保换队伍通过，或同意一个不体面的交易；队伍越过线，但有人留下。", conflict: "让谁过 vs 谁留下", change: "越线的代价是队伍最终形态缺人", characterKnowledge: "主角：第一次用‘我是谁’换‘谁能活’" }
  ], stoppingPoint: "线那边的灯亮着，像另一个世界的门口。" },
  { id: "ch-28", chapterNumber: 28, primaryArcId: "arc-crossing", supportingArcIds: ["arc-party"], plotNodeIds: ["pn-18"], chapterGoal: "越过封锁线，但以被‘放过去’而非被接纳的方式。", progressionAmount: 0.94, scenes: [
    { beat: 1, summary: "他们越过线：不是凯旋，是交易/名额/留下某人换来的放行；队伍在线的另一侧重新点数，少了人。", conflict: "过来了 vs 不是被接纳", change: "队伍最终形态定型，欠下一笔必须还的债", characterKnowledge: "众人：知道自己是‘被放进来’的，不是‘被救’的" },
    { beat: 2, summary: "线内不是安全区，是登记、配给、审查、焚化炉；普通人在这里更脆弱，有人开始怀念线外。", conflict: "安全区承诺 vs 另一种秩序", change: "‘安全区’这个概念被证伪", characterKnowledge: "主角：第一次不知道该把队伍往哪带" },
    { beat: 3, summary: "他看见黑潮止于一条直线：不是地形，不是墙，是笔直得不像自然现象的边界。", conflict: "自然灾难 vs 人造边界", change: "世界级异常进入读者视野", characterKnowledge: "主角：没有解释，只记下" }
  ], stoppingPoint: "那条线安静地横在地平线上，像有人用尺子画过。" },
  { id: "ch-29", chapterNumber: 29, primaryArcId: "arc-crossing", supportingArcIds: ["arc-mystery"], plotNodeIds: ["pn-18"], chapterGoal: "拆掉‘安全区’承诺，并让第一卷目标兑现后被证伪。", progressionAmount: 0.97, scenes: [
    { beat: 1, summary: "线内的秩序展示：登记、配给、审查、焚化炉；队伍为了留下必须交出名字/身份/某种自由。", conflict: "留下 vs 保持自己", change: "第一阶段目标达成，但意义被推翻", characterKnowledge: "众人：知道活下来不等于被接纳" },
    { beat: 2, summary: "主角发现名单/登记系统里没有‘外来者’这一栏，也没有他的记录；他的身份异常与制度异常对上。", conflict: "想被登记 vs 系统没有他的位置", change: "他开始怀疑‘安全区’本身也是被人设计的", characterKnowledge: "主角：第一次把世界异常与自己的异常放在一起" },
    { beat: 3, summary: "他回到能看到直线的地方；线仍在，安静得不对。", conflict: "该走 vs 该看", change: "他决定留下观察，而不是继续逃", characterKnowledge: "主角：第一次主动选择‘弄清楚’而不是‘活下去’" }
  ], stoppingPoint: "直线的一端，似乎比昨天近了一点。" },
  { id: "ch-30", chapterNumber: 30, primaryArcId: "arc-escape-main", supportingArcIds: ["arc-party", "arc-mystery"], plotNodeIds: ["pn-20"], chapterGoal: "完成第一卷独立结尾：兑现人格命题、词条语言变化、世界级钩子。", progressionAmount: 1.0, scenes: [
    { beat: 1, summary: "队伍安置后的现状：谁在、谁不在、谁不说话；主角把失去的人名写下来，包括小满。", conflict: "活下来 vs 记得", change: "第一卷人际关系定型", characterKnowledge: "众人：各自带着代价进入下一阶段" },
    { beat: 2, summary: "他做出一个‘非最优’的选择：为一个不值得救的人/一群陌生人付代价，明知会降低自己的生存率；词条第一次以‘推测/可信度’句式出现，而不是结论。", conflict: "最优解 vs 我要做的选择", change: "人格命题正面兑现；语言永久改变", characterKnowledge: "主角：第一次说出‘我推测’，而不是‘我知道’" },
    { beat: 3, summary: "他回到直线边，把失去者的名字念了一遍；直线开始移动——像扫描，也像被调试。", conflict: "世界异常 vs 无解释", change: "第一卷结束，第二卷钩子成立", characterKnowledge: "主角：知道自己会继续看下去" }
  ], stoppingPoint: "那条线动了。不是黑潮在动——是线本身，像有人在校准它。" }
];

const designArtifacts = [
  {
    id: "design-book-structure-6vol", domain: "CUSTOM", name: "全书结构｜六卷与五级真相阶梯（作者已审）",
    naturalLanguageDesc: "全书按 6 卷组织，但实验世界为 4 个 + 现实篇。卷一黑潮边境（1-30章）只给异常与词条失效；卷二黑潮语法（31-60）才给魔法语法；卷三丧尸概率（61-100）；卷四连续性（101-140）；卷五最终实验世界（141-180）；卷六现实（181-220，仅骨架）。五级真相阶梯：词条会错→规则可拆→记忆结构异常→记忆人工→世界人工。每卷必须完成一个人格命题、一次能力跃迁和一次不可逆失去。卷一不得出现AI/实验/模拟/研究员/fork解释。",
    structuredPayload: { status: "AUTHOR_ACCEPTED", volumes: 6, experimentalWorlds: 4, volumeOneChapters: 30, truthLadder: ["词条会错", "规则可拆", "记忆异常", "记忆人工", "世界人工"] }, constraints: []
  },
  {
    id: "design-volume1-outline-30", domain: "CUSTOM", name: "第一卷结构｜黑潮边境 30 章（作者已审）",
    naturalLanguageDesc: "卷一三幕：1-10 黑潮首现/队伍成形/正确性税；11-20 词条出错/魔法失效/越级/误判发生；21-30 清算/重组/身份异常/越线/安全区证伪。第10章让‘他的话被执行’导致死亡；第17章胜利必须暴露机制、身体过载、封锁线窗口缩短；第20章误判为复合三层（旧样本、人员分配、把92%当知识），只发生不结算；21-22结算，死者为小满（16岁脚程慢，想去安全区找姐姐），无人原谅；23交权；24停用词条失败；25身份异常（自视空白+假解释‘外来者’）；26抵达封锁线；27资格与记忆目录；28越线；29安全区证伪；30非最优选择与‘推测’句式，直线开始移动。",
    structuredPayload: { status: "AUTHOR_ACCEPTED", acts: [[1,10],[11,20],[21,30]], chapterThirty: "独立卷末", death: "小满", identityAnomaly: "自视空白+外来者假解释", ending: "直线移动" }, constraints: []
  },
  {
    id: "design-volume1-cast", domain: "CHARACTER", name: "第一卷人物槽位（WORKING_ONLY，可改）",
    naturalLanguageDesc: "主角顾临（WORKING_NAME，表层姓名未锁）：现代记忆、词条、把问题拆解；卷末学会说‘我推测’。弥拉（本地搭档）：懂人不懂系统，最早发现他记忆只有目录。赫德（老兵）：战斗导师，教他‘眼睛比手快’，卷末仍活着但伤残。卡尔（务实主义者）：效率优先，第10章替他执行判断，第23章要求分权。小满（16岁，脚程慢，想去安全区找姐姐）：第22章死亡，死因直接来自主角分配。伊莱（幸存者，潜在背叛者）：词条测得出心率测不出动机。赛拉（医者/队伍黏合剂）：负责把死亡变成可记录的名单。以上名字均为工作名，作者可随时替换；不得在正文中把任何角色写成系统宿主或实验知情者。",
    structuredPayload: { status: "WORKING_ONLY", namesLocked: false, protagonist: "顾临", cast: ["弥拉", "赫德", "卡尔", "小满", "伊莱", "赛拉"], death: "小满" }, constraints: []
  }
];

const designProposal = await command({ command: "DESIGN_PROPOSE", scope, changeSet: { baseRevisionId: currentDesign.id, added: designArtifacts, updated: [], removed: [] } });
console.log("DESIGN_PROPOSE", JSON.stringify(designProposal).slice(0, 2000));
if (!designProposal.success) process.exit(1);
const designProposalId = designProposal.data?.proposal?.id ?? designProposal.data?.id;
const designAccept = await command({ command: "DESIGN_ACCEPT", proposalId: designProposalId, expectedCurrentRevisionId: currentDesign.id });
console.log("DESIGN_ACCEPT", JSON.stringify(designAccept).slice(0, 2000));
if (!designAccept.success) process.exit(1);

const chapterMap = new Map(currentPlan.chapterContracts.map((chapter) => [chapter.id, chapter]));
chapterMap.set("ch-01", {
  ...chapterMap.get("ch-01"),
  chapterGoal: "在词条与世界反差中活过黑潮第一击，并第一次触发词条。",
  scenes: [
    { beat: 1, summary: "主角在边境荒路醒来，找到半块干硬面包和一把锈剑；脑中浮出【干硬面包｜不建议食用】【锈剑｜刃口卷曲，不建议用于处理食品】，他饿得发笑，还是吃了。词条语气像生活助手，信息现代、过度详细，在这个世界毫无用处。", conflict: "饥饿 vs 明显荒谬的助手式建议", change: "读者先认识词条的语气与局限；主角把词条当成穿越福利，毫不惊讶", characterKnowledge: "主角：只知道自己像记得很多事，却想不起怎么来的；不把词条当系统" },
    { beat: 2, summary: "未知犬科黑潮生物突袭；濒死时词条给出体重、前肢异常、口腔组织坏死、不建议接触体液，并夹着‘请用流动清水持续冲洗’的助手残留。", conflict: "怪物扑击 vs 没有称手武器", change: "词条第一次在生死场景中有用但不完整", characterKnowledge: "主角：把词条当紧张幻觉，却下意识照做" },
    { beat: 3, summary: "靠地形与锈剑脱身，受伤、物资受损；他抬头看见地平线变黑。", conflict: "体力与恐惧的赛跑", change: "暂时活下来，但知道刚才那只只是第一只", characterKnowledge: "主角：开始怀疑那些信息不完全是自己的想法" }
  ],
  stoppingPoint: "他抬头，发现地平线正在变黑——刚才那只不是灾难，只是灾难的第一只。"
});
chapterMap.set("ch-10", {
  ...chapterMap.get("ch-10"),
  chapterGoal: "让路线判断被事实验证，同时收第一笔‘正确性税’：他的话被执行，死亡成为追债。",
  scenes: [
    { beat: 1, summary: "近道队按主角给出的概率判断分兵；不是‘他们不听’，而是卡尔替他执行了判断，把具体的人分到了近道队。", conflict: "概率判断 vs 被当成命令", change: "主角第一次意识到自己的话会变成别人的行动", characterKnowledge: "主角：知道自己给的不是建议，是别人会照做的决定" },
    { beat: 2, summary: "近道队遭遇灾难；主角队因绕路避开致命地点，活下来的人靠别人的死证明。", conflict: "活下来 vs 追债", change: "威望上升，同时欠下说不清的东西", characterKnowledge: "众人：确认判断值得信；主角：知道是赌对了，不是一定对" },
    { beat: 3, summary: "有人质问‘你早知道为什么不拦’；卡尔沉默，主角第一次把‘说出去的话’和‘别人的命’连在一起。", conflict: "被依赖 vs 被追责", change: "他开口前开始迟疑；这道迟疑会在第17、20章要命", characterKnowledge: "主角：第一次把语言当成责任" }
  ],
  stoppingPoint: "他开始在每次开口前多犹豫一秒——而这一秒，可能在下一场战斗里要命。"
});
chapterMap.set("ch-17", {
  ...chapterMap.get("ch-17"),
  chapterGoal: "兑现越级胜利，但让胜利暴露机制、身体过载与更大的麻烦。",
  scenes: [
    { beat: 1, summary: "主角把观察—修正—预测推入实战，配合队友击败强敌；对手在倒下前说‘你在看我’，威望与恐惧同时到账。", conflict: "上次赢不了的东西 vs 这次必须过", change: "从‘脑子好用’变成‘关键战力’，也第一次被当作非人怪物", characterKnowledge: "众人：开始依赖他；对手/旁观者：开始怕他" },
    { beat: 2, summary: "胜利后他出现并行认知过载：头痛、短暂失神、视野缺损；旧伤复发，为第20-22章误判埋下身体诱因。", conflict: "还能再算一次 vs 身体已经到上限", change: "能力第一次有可复发代价", characterKnowledge: "主角：知道自己不是无限算力" },
    { beat: 3, summary: "追兵/征用/检疫因这场战斗提前，封锁线时间窗被压缩；胜利制造了更大的问题。", conflict: "赢了这一场 vs 输掉时间", change: "队伍必须在更短时间内抵达封锁线", characterKnowledge: "众人：知道麻烦变大了" }
  ],
  stoppingPoint: "胜利的欢呼还没停，主角发现——强敌后颈的污染纹路，和他在边境镇见过的符号一模一样。"
});
chapterMap.set("ch-20", {
  ...chapterMap.get("ch-20"),
  chapterGoal: "让第一次重大误判发生但不结算：复合三层错误，把92%当成知识。",
  scenes: [
    { beat: 1, summary: "基于三只样本的‘规律’被用作关键决策；主角第一次用确定语气下达人员分配，绕过第7章建立的规则。", conflict: "需要确定性 vs 只能提供概率", change: "命令下达，退路的一部分被他亲手拆掉", characterKnowledge: "主角：把‘推测’当成了‘结论’；队伍：把它当成保证" },
    { beat: 2, summary: "黑潮在污染下改了行为规则，旧样本失效；被分配到错误位置的人失联；主角的92%置信度在同一秒变成‘无法确认’。", conflict: "92% vs 无法确认", change: "三层错误同时成立：旧样本、人员分配、把概率当知识", characterKnowledge: "主角：第一次确认词条会非常自信地错" },
    { beat: 3, summary: "他试图追责/修正，发现关键退路已被自己先前的命令占死；本章只让错误发生，不结算。", conflict: "想修 vs 修不了", change: "错误悬在所有人头上，下一章才结算", characterKnowledge: "主角：知道自己必须重新定义自己提供的到底是什么" }
  ],
  stoppingPoint: "他再看一眼词条——92%变成了‘无法确认’。"
});
for (const chapter of newChapters) chapterMap.set(chapter.id, chapter);
const updatedChapters = [...chapterMap.values()];

const planChange = {
  baseRevisionId: currentPlan.id,
  bookContract: { title: "《万物词条》（暂定名）", premise: currentPlan.bookContract.premise, theme: currentPlan.bookContract.theme },
  addedVolumes: volume2to6,
  updatedVolumes: [{ ...currentPlan.volumeContracts[0], title: "第一卷 黑潮·边境（暂名）", targetChapterRange: { start: 1, end: 30 }, milestones: [...currentPlan.volumeContracts[0].milestones, "第21-22章清算与具体死亡", "第23章交权与决策机制改变", "第25章身份第一层异常", "第26-28章越线与资格", "第29-30章安全区证伪与推测"], exitCondition: "队伍越过封锁线，但安全区被证伪；小满死亡且无人原谅；词条语言变为推测；黑潮止于一条会移动的直线。", hardConstraints: [...currentPlan.volumeContracts[0].hardConstraints, { id: "hc-05", text: "第10、17章必须收‘正确性税’；第20章误判不可逆，代价落在具体的人。" }, { id: "hc-06", text: "第25章只给身份异常和‘外来者’假解释，不得揭示AI/实验/模拟。" }] }],
  addedArcs: [
    { id: "arc-crossing", arcType: "MAIN", title: "封锁线与资格线", goal: "把地理目标换成人的目标：谁有资格进入安全区。", entryConditions: ["抵达封锁线"], exitConditions: ["越过线但安全区被证伪"], entityIds: [], plotNodeIds: ["pn-17", "pn-18"], status: "ACTIVE" },
    { id: "arc-identity", arcType: "MYSTERY", title: "自己不在索引里", goal: "给主角身份第一层异常，并给读者可接受的假解释。", entryConditions: ["词条对自身无输出"], exitConditions: ["读者接受‘外来者’假解释但保留怀疑"], entityIds: [], plotNodeIds: ["pn-16"], status: "ACTIVE" }
  ],
  addedPlotNodes: newPlotNodes,
  addedChapterContracts: newChapters,
  updatedChapterContracts: updatedChapters,
  maturity: "OUTLINED"
};
const planProposal = await command({ command: "PLAN_PROPOSE", scope, changeSet: planChange });
console.log("PLAN_PROPOSE", JSON.stringify(planProposal).slice(0, 2000));
if (!planProposal.success) process.exit(1);
const planProposalId = planProposal.data?.proposal?.id ?? planProposal.data?.id;
const planAccept = await command({ command: "PLAN_ACCEPT", proposalId: planProposalId, expectedCurrentRevisionId: currentPlan.id });
console.log("PLAN_ACCEPT", JSON.stringify(planAccept).slice(0, 2000));
if (!planAccept.success) process.exit(1);

writeFileSync(".tmp/authoring-outline-result.json", JSON.stringify({ designProposalId, planProposalId, design: designAccept.data, plan: planAccept.data }, null, 2) + "\n");
console.log("OUTLINE_ACCEPTED");
