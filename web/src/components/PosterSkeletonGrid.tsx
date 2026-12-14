/**
 * 1:1 比例 2:3 海报扫光骨架屏（#3）：
 * 与最终网格列数和间距完全一致，零 CLS 布局跳动。
 */
export function PosterSkeletonGrid({ count = 10 }: { count?: number }) {
  return (
    <div
      aria-busy="true"
      aria-label="正在加载片单"
      className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4 lg:grid-cols-5 lg:gap-5"
    >
      {Array.from({ length: count }, (_, idx) => (
        <div key={idx} className="flex flex-col">
          <div className="cb-sweep relative aspect-[2/3] w-full overflow-hidden rounded-xl border border-white/6 bg-[#151821]" />
          <div className="cb-sweep relative mt-2.5 h-3.5 w-4/5 overflow-hidden rounded bg-[#181b25]" />
          <div className="cb-sweep relative mt-1.5 h-2.5 w-2/5 overflow-hidden rounded bg-[#151821]" />
        </div>
      ))}
    </div>
  );
}
