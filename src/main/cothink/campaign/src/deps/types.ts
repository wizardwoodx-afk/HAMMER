export interface DepNode { readonly id: string; readonly title: string; readonly spoonCost: number; }
export interface DepEdge { readonly from: string; readonly to: string; readonly kind: string; }
