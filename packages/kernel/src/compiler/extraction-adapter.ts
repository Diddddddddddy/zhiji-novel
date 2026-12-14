import type {
  CandidateMention,
  CandidateEntity,
  HardCanonCandidate,
  SoftSemanticAssertion,
  KnowledgeCandidate,
  TemporalCandidate,
  NarrativeReadStore,
  ProjectBranch
} from "@narrative-os/contracts";
import type { Segment } from "./segmentation.js";

function mentionRange(match: RegExpExecArray, text: string, fromOffset = 0) {
  const relative = match[0].indexOf(text, fromOffset);
  const startOffset = match.index + Math.max(relative, 0);
  return { startOffset, endOffset: startOffset + text.length };
}

/** Hard authority candidates require an asserted current-scene statement. */
function isAssertedSentence(text: string): boolean {
  return !/(?:没有|并没有|未曾|并未|不是|并非|不曾|假如|如果|若是|要是|倘若|万一|据说|传言|谣言|有人说|梦见|梦到|回忆|想起|remembered|recalled|rumou?r|if\b|would\b|said\s*:)/i.test(text);
}

export interface ExtractionResult {
  mentions: CandidateMention[];
  entities: CandidateEntity[];
  hardCanonCandidates: HardCanonCandidate[];
  softSemanticAssertions: SoftSemanticAssertion[];
  knowledgeCandidates: KnowledgeCandidate[];
  temporalCandidates: TemporalCandidate[];
}

export interface SemanticExtractionAdapter {
  name: string;
  version: string;
  extract(
    content: string,
    segments: Segment[],
    scope: ProjectBranch,
    readStore: NarrativeReadStore
  ): Promise<ExtractionResult> | ExtractionResult;
}

export class DeterministicRuleExtractor implements SemanticExtractionAdapter {
  name = "deterministic-rule-extractor";
  version = "1.0.0";

  private customHandlers: Array<(content: string, segments: Segment[]) => Partial<ExtractionResult>> = [];

  registerHandler(handler: (content: string, segments: Segment[]) => Partial<ExtractionResult>): void {
    this.customHandlers.push(handler);
  }

  extract(
    content: string,
    segments: Segment[],
    scope: ProjectBranch,
    readStore: NarrativeReadStore
  ): ExtractionResult {
    const mentions: CandidateMention[] = [];
    const entities: CandidateEntity[] = [];
    const hardCanonCandidates: HardCanonCandidate[] = [];
    const softSemanticAssertions: SoftSemanticAssertion[] = [];
    const knowledgeCandidates: KnowledgeCandidate[] = [];
    const temporalCandidates: TemporalCandidate[] = [];

    let candidateIdCounter = 1;

    // 1. Explicit Item Transfer rule
    // Matches patterns like: "张三把青龙剑交给了李四" or "gave sword to"
    const transferPatterns = [
      /(.+?)把(.+?)交给了(.+?)(?:[，。！？\n]|$)/g,
      /(.+?) gave (.+?) to (.+?)(?:[.,!?\n]|$)/gi
    ];

    for (const pattern of transferPatterns) {
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(content)) !== null) {
        if (!isAssertedSentence(match[0])) continue;
        const fromName = match[1]?.trim() ?? "";
        const itemName = match[2]?.trim() ?? "";
        const toName = match[3]?.trim() ?? "";
        const startOffset = match.index;
        const endOffset = startOffset + match[0].length;

        hardCanonCandidates.push({
          id: `cand-hard-${candidateIdCounter++}`,
          eventType: "ItemOwnershipTransferred",
          payload: {
            rawPhrase: match[0].trim()
          },
          identityReferences: [
            { payloadKey: "previousOwnerEntityId", mentionText: fromName, sourceRange: mentionRange(match, fromName) },
            { payloadKey: "itemEntityId", mentionText: itemName, sourceRange: mentionRange(match, itemName) },
            { payloadKey: "newOwnerEntityId", mentionText: toName, sourceRange: mentionRange(match, toName) }
          ],
          authorityBasis: "EXPLICIT_TEXT",
          evidenceAnchorId: `anchor-seg-${startOffset}`,
          sourceRange: { startOffset, endOffset },
          confidence: 1.0,
          riskLevel: "LOW"
        });
      }
    }

    // 2. Character Life Status rule (e.g. "李四倒在血泊中身亡", "Li Si died", "李四被杀")
    const lifeStatusPatterns = [
      /(.+?)(?:倒在血泊中身亡|身亡|去世|气绝身亡|被杀)(?:[，。！？\n]|$)/g,
      /(.+?) (?:died|was killed|passed away)(?:[.,!?\n]|$)/gi
    ];

    for (const pattern of lifeStatusPatterns) {
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(content)) !== null) {
        if (!isAssertedSentence(match[0])) continue;
        const charName = match[1]?.trim() ?? "";
        const startOffset = match.index;
        const endOffset = startOffset + match[0].length;

        hardCanonCandidates.push({
          id: `cand-hard-${candidateIdCounter++}`,
          eventType: "CharacterLifeStatusChanged",
          payload: {
            status: "DEAD",
            rawPhrase: match[0].trim()
          },
          identityReferences: [
            { payloadKey: "characterEntityId", mentionText: charName, sourceRange: mentionRange(match, charName) }
          ],
          authorityBasis: "EXPLICIT_TEXT",
          evidenceAnchorId: `anchor-seg-${startOffset}`,
          sourceRange: { startOffset, endOffset },
          confidence: 1.0,
          riskLevel: "HIGH"
        });
      }
    }

    // 3. Location change rule (e.g. "张三来到了黑风寨", "Zhang San arrived at Black Wind")
    const locationPatterns = [
      /(.+?)来到了(.+?)(?:[，。！？\n]|$)/g,
      /(.+?) arrived at (.+?)(?:[.,!?\n]|$)/gi
    ];

    for (const pattern of locationPatterns) {
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(content)) !== null) {
        if (!isAssertedSentence(match[0])) continue;
        const charName = match[1]?.trim() ?? "";
        const locName = match[2]?.trim() ?? "";
        const startOffset = match.index;
        const endOffset = startOffset + match[0].length;

        hardCanonCandidates.push({
          id: `cand-hard-${candidateIdCounter++}`,
          eventType: "CharacterLocationChanged",
          payload: {
            rawPhrase: match[0].trim()
          },
          identityReferences: [
            { payloadKey: "characterEntityId", mentionText: charName, sourceRange: mentionRange(match, charName) },
            { payloadKey: "locationEntityId", mentionText: locName, sourceRange: mentionRange(match, locName) }
          ],
          authorityBasis: "EXPLICIT_TEXT",
          evidenceAnchorId: `anchor-seg-${startOffset}`,
          sourceRange: { startOffset, endOffset },
          confidence: 0.98,
          riskLevel: "LOW"
        });
      }
    }

    // 4. Soft Semantic Inference rule (e.g. emotions, psychological subtext)
    const softPatterns = [
      /(.+?)心中(?:充满|感到|暗想)(.+?)(?:[，。！？\n]|$)/g,
      /(.+?) felt (?:deeply|secretly) (.+?)(?:[.,!?\n]|$)/gi
    ];

    for (const pattern of softPatterns) {
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(content)) !== null) {
        const charName = match[1]?.trim() ?? "";
        const emotion = match[2]?.trim() ?? "";
        const startOffset = match.index;
        const endOffset = startOffset + match[0].length;

        softSemanticAssertions.push({
          id: `cand-soft-${candidateIdCounter++}`,
          assertionType: "CharacterEmotion",
          payload: {
            character: charName,
            emotion,
            interpretation: `Inferred inner emotional state: ${emotion}`
          },
          authorityBasis: "LLM_INFERENCE",
          evidenceAnchorId: `anchor-seg-${startOffset}`,
          sourceRange: { startOffset, endOffset },
          confidence: 0.99, // Even with 0.99 confidence, remains Soft Semantic
          interpretiveNotes: "Subjective prose interpretation"
        });
      }
    }

    // 5. Faction / Organization membership change rule
    // 5a. Compound leave and join pattern (e.g. "张三脱离了丐帮，拜入了武当派。")
    const compoundPatterns = [
      /(?:^|[，。！？\n\s])([^，。！？\n]+?)(?:脱离了|退出了)([^，。！？\n]+?)[，,]\s*(?:又|随后|便)?(?:拜入了|加入了)([^，。！？\n]+?)(?:[，。！？\n]|$)/g,
      /(?:^|[.,!?\n\s])([^.,!?\n]+?) left ([^.,!?\n]+?)[,;]\s*(?:and\s+)?joined ([^.,!?\n]+?)(?:[.,!?\n]|$)/gi
    ];
    let matchedCompound = false;
    for (const pattern of compoundPatterns) {
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(content)) !== null) {
        if (!isAssertedSentence(match[0])) continue;
        matchedCompound = true;
        const charName = match[1]?.trim() ?? "";
        const leaveFaction = match[2]?.trim() ?? "";
        const joinFaction = match[3]?.trim() ?? "";
        const startOffset = match.index;
        const endOffset = startOffset + match[0].length;

        hardCanonCandidates.push({
          id: `cand-hard-${candidateIdCounter++}`,
          eventType: "FactionMembershipChanged",
          payload: {
            action: "LEAVE",
            rawPhrase: match[0].trim()
          },
          identityReferences: [
            { payloadKey: "memberEntityId", mentionText: charName, sourceRange: mentionRange(match, charName) },
            { payloadKey: "factionEntityId", mentionText: leaveFaction, sourceRange: mentionRange(match, leaveFaction) }
          ],
          authorityBasis: "EXPLICIT_TEXT",
          evidenceAnchorId: `anchor-seg-${startOffset}`,
          sourceRange: { startOffset, endOffset },
          confidence: 0.99,
          riskLevel: "LOW"
        });

        hardCanonCandidates.push({
          id: `cand-hard-${candidateIdCounter++}`,
          eventType: "FactionMembershipChanged",
          payload: {
            action: "JOIN",
            rawPhrase: match[0].trim()
          },
          identityReferences: [
            { payloadKey: "memberEntityId", mentionText: charName, sourceRange: mentionRange(match, charName) },
            { payloadKey: "factionEntityId", mentionText: joinFaction, sourceRange: mentionRange(match, joinFaction) }
          ],
          authorityBasis: "EXPLICIT_TEXT",
          evidenceAnchorId: `anchor-seg-${startOffset}`,
          sourceRange: { startOffset, endOffset },
          confidence: 0.99,
          riskLevel: "LOW"
        });
      }
    }

    if (!matchedCompound) {
      // 5b. Individual join pattern (e.g. "张三拜入了丐帮")
      const factionJoinPatterns = [
        /(?:^|[，。！？\n\s])([^，。！？\n]+?)(?:拜入了|加入了|投奔了)([^，。！？\n]+?)(?:[，。！？\n]|$)/g,
        /(?:^|[.,!?\n\s])([^.,!?\n]+?) joined ([^.,!?\n]+?)(?:[.,!?\n]|$)/gi
      ];
      for (const pattern of factionJoinPatterns) {
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(content)) !== null) {
          if (!isAssertedSentence(match[0])) continue;
          const charName = match[1]?.trim() ?? "";
          const factionName = match[2]?.trim() ?? "";
          const startOffset = match.index;
          const endOffset = startOffset + match[0].length;

          hardCanonCandidates.push({
            id: `cand-hard-${candidateIdCounter++}`,
            eventType: "FactionMembershipChanged",
            payload: {
              action: "JOIN",
              rawPhrase: match[0].trim()
            },
            identityReferences: [
              { payloadKey: "memberEntityId", mentionText: charName, sourceRange: mentionRange(match, charName) },
              { payloadKey: "factionEntityId", mentionText: factionName, sourceRange: mentionRange(match, factionName) }
            ],
            authorityBasis: "EXPLICIT_TEXT",
            evidenceAnchorId: `anchor-seg-${startOffset}`,
            sourceRange: { startOffset, endOffset },
            confidence: 0.99,
            riskLevel: "LOW"
          });
        }
      }

      // 5c. Individual leave pattern (e.g. "张三脱离了丐帮")
      const factionLeavePatterns = [
        /(?:^|[，。！？\n\s])([^，。！？\n]+?)(?:脱离了|退出了|背叛了)([^，。！？\n]+?)(?:[，。！？\n]|$)/g,
        /(?:^|[.,!?\n\s])([^.,!?\n]+?) left ([^.,!?\n]+?)(?:[.,!?\n]|$)/gi
      ];
      for (const pattern of factionLeavePatterns) {
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(content)) !== null) {
          if (!isAssertedSentence(match[0])) continue;
          const charName = match[1]?.trim() ?? "";
          const factionName = match[2]?.trim() ?? "";
          const startOffset = match.index;
          const endOffset = startOffset + match[0].length;

          hardCanonCandidates.push({
            id: `cand-hard-${candidateIdCounter++}`,
            eventType: "FactionMembershipChanged",
            payload: {
              action: "LEAVE",
              rawPhrase: match[0].trim()
            },
            identityReferences: [
              { payloadKey: "memberEntityId", mentionText: charName, sourceRange: mentionRange(match, charName) },
              { payloadKey: "factionEntityId", mentionText: factionName, sourceRange: mentionRange(match, factionName) }
            ],
            authorityBasis: "EXPLICIT_TEXT",
            evidenceAnchorId: `anchor-seg-${startOffset}`,
            sourceRange: { startOffset, endOffset },
            confidence: 0.99,
            riskLevel: "LOW"
          });
        }
      }
    }

    // Run any registered custom handlers
    for (const handler of this.customHandlers) {
      const custom = handler(content, segments);
      if (custom.mentions) mentions.push(...custom.mentions);
      if (custom.entities) entities.push(...custom.entities);
      if (custom.hardCanonCandidates) hardCanonCandidates.push(...custom.hardCanonCandidates);
      if (custom.softSemanticAssertions) softSemanticAssertions.push(...custom.softSemanticAssertions);
      if (custom.knowledgeCandidates) knowledgeCandidates.push(...custom.knowledgeCandidates);
      if (custom.temporalCandidates) temporalCandidates.push(...custom.temporalCandidates);
    }

    return {
      mentions,
      entities,
      hardCanonCandidates,
      softSemanticAssertions,
      knowledgeCandidates,
      temporalCandidates
    };
  }
}
