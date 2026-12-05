// src/client/layout.ts — Re-exports pure layout & causal-chain helpers for client components and tests
export {
  CARD_H,
  CARD_W,
  COL_GAP,
  PAD_X,
  PAD_Y,
  ROW_GAP,
  collectAtlasSourceFiles,
  computeAtlasLayout,
  traceCausalChain,
  type CausalChainTrace,
  type PositionedNode,
} from '../shared/layout.ts'
