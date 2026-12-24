import { CalmTileGallery } from './board/CalmTileGallery';
import { CharacterGallery } from './board/CharacterGallery';
import { CalmFlowTileGallery, FlowTileGallery } from './board/FlowTileGallery';
import { PortholeTileGallery } from './board/PortholeTileGallery';
import { ShelfTileGallery } from './board/ShelfTileGallery';
import { QueueGallery } from './board/items/QueueGallery';
import { PrefabBoardGallery } from './crews/PrefabBoardGallery';
import { FlowBoardBlankGallery, FlowBoardEditGallery, FlowBoardGallery, FlowBoardLiveGallery, FlowBoardSheetsGallery } from './flowboard/FlowBoardGallery';
import { CrewGallery, PrefabGallery, NewHuddleGallery } from './crews/PrefabGallery';
import { StatusMarkGallery } from './board/StatusMarkGallery';
import { CrowdedOrchestratorGallery, TileGallery } from './board/TileGallery';
import { StepsGallery } from './board/items/StepsGallery';
import { HuddleBoardExpandedGallery, HuddleBoardGallery, HuddleCrewGallery, HuddlePopupRowGallery, HuddleGallery, HuddleSimulatorGallery, HuddleWatchGallery } from './board/HuddleGallery';
import { QuickAskDialogGallery, QuickAskGallery } from './board/QuickAskGallery';
import { BoardsGallery, BoardsHomeGallery, DeleteBoardGallery, NewBoardGallery, PauseBoardGallery } from './chrome/BoardsGallery';
import { ElsewhereGallery } from './inbox/ElsewhereGallery';
import { useSimplified } from './design';
import { aloneRule, useGallerySection } from './gallery-section';
import { ComponentGallery, ReadoutGallery } from './ui/ComponentGallery';
import { FlowLinksGallery } from './flowboard/FlowLinksGallery';
import { WhiteboardGallery } from './whiteboard/WhiteboardGallery';

/**
 * The dev gallery at `#gallery`: every primitive in every state, every tile state, every character pose, under the
 * Simplified design every status mark and an agent's calm tile in each status, every look of a steps card,
 * a queue's looks, the quick ask on a tile, a crew prefab's flow editor, the crew library and a crew's prompt box, and last
 * (so it moves nothing above) a crowded orchestrator's tile and the component gallery's readouts, then the board menu's Boards section and the Boards home, a flow board's lanes, the same being edited, a whiteboard, and the links to a flow board. A queue handed on has its own page.
 *
 * `#gallery?section=<test id>` shows that section alone, the others hidden, so its shots hold whatever another section
 * does. Without it the page is whole, for people.
 */
export function Gallery() {
  const simplified = useSimplified();
  const section = useGallerySection();
  return (
    <div className="gallery" data-section={section ?? undefined}>
      {section !== null && <style>{aloneRule(section)}</style>}
      <ComponentGallery />
      <TileGallery />
      <CharacterGallery captain={simplified} />
      {simplified && <StatusMarkGallery />}
      {simplified && <CalmTileGallery />}
      <StepsGallery />
      <QueueGallery />
      <QuickAskGallery />
      <PrefabGallery />
      <CrewGallery />
      {/* Last, in the order they were added: each sits below every shot with an older baseline, and the foot below keeps
          the page's end out of reach, so adding one moves none of them. */}
      <CrowdedOrchestratorGallery />
      <ReadoutGallery />
      <QuickAskDialogGallery />
      <HuddleGallery />
      <HuddleCrewGallery />
      <HuddleWatchGallery />
      <NewHuddleGallery />
      <HuddleBoardGallery />
      <PortholeTileGallery />
      <ShelfTileGallery />
      <PrefabBoardGallery />
      <HuddlePopupRowGallery />
      <HuddleSimulatorGallery />
      <BoardsGallery />
      <DeleteBoardGallery />
      <NewBoardGallery />
      <PauseBoardGallery />
      <ElsewhereGallery />
      {simplified ? <CalmFlowTileGallery /> : <FlowTileGallery />}
      <BoardsHomeGallery />
      <HuddleBoardExpandedGallery />
      <FlowBoardGallery />
      <FlowBoardLiveGallery />
      <FlowBoardEditGallery />
      <FlowBoardSheetsGallery />
      <FlowBoardBlankGallery />
      <WhiteboardGallery />
      <FlowLinksGallery />
      <GalleryFoot />
    </div>
  );
}

/**
 * A screen's height of empty page below the last gallery. A shot scrolls its section to the middle of the window unless
 * the page's end stops it; with the end a screen away, no section reaches it, so a taller page moves no shot.
 */
function GalleryFoot() {
  return <div className="gallery-foot" aria-hidden="true" />;
}
