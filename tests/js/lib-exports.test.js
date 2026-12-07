'use strict';
// The names lib.js exports to the tests (and so the helpers the page shares), pinned: splitting lib.js into per-area files must neither
// drop nor add one. A new helper is added here on purpose, in the same commit that exports it.
const test = require('node:test');
const assert = require('node:assert/strict');

const EXPORTS = `
CHART_BUCKET_MS CLICK_OPEN_HINT FIBRE_KM_PER_RTT_MS FOG_DEG FOG_N FOG_NX FOG_NY FOG_TAU_CLEAR FOG_TAU_LIVE FOG_W_MAX FOG_W_MIN
GEO_AGREE_KM GEO_GUESS_NOTE HANDOFF_KINDS HEALTH_COLORS HEALTH_ERR_PCT HEALTH_WARN_PCT HEALTH_WINDOWS LABEL_SLANT
LANDING_MIN_K LEGEND_VIEWS LOADING_MAX_S OTHER_FOLD_ABOVE PLACE_VIAS PROBABLE_NOTE RATE_TAU SEARCH_CAP
SELECTED_ROUTE_COLOR SHOW_ISP_HOPS SUGGEST_MAX_BODY TRACE_LAYERS TRUNK_MIN UNLOCATED WINDOW_MS addWan agoShort
airportCodes appChips appName appTotals asnGather asnLinkHtml asnTarget atPlace backboneEdges backboneStyle barSpan
bucketMeans builtAgo bundleRoutes cableFacts cableUrl cablesNearOf clickHint commonEnd coordsHtml createPanelNav dataAge
destPkts destRttOf deviceNaming dotPx easeWidth encSplit endKey endText entryRank fitScale focusDests fogAgeLevel fogAt
fogCellBox fogCellLL fogDecay fogDensity fogGrid fogIndex fogLevel fogObserve fogRanges fogRouteCells fogSegCells
fogSpan fogUsageWidth fogVisibleCells foldTail geoConfNote geoSourceHtml geoSourceInfo geoSpread geoSrcOf geoSummary
geoVoteRows geoVotesNote greatCircleMid groupRouters handoffEvidence handoffKind healthChip healthHtml healthPps
healthRows healthSpark healthTone hideHops hitPx homeQuery hopDotIsGuess hopDotNote hopIsGuess hopIxsOf hopMethodTag
hopMethodTip hopProbable hopSourceBadge hopWhere hopWhereHtml hopsAbout hoverKey ipRank ipToBig isDrawable isPlaced ispEdgeTarget ispLayers
ispLinkAlpha ispLinkKey ispPaths ispRouterGraph ispRoutes ispTree ispTreeSpots kmLL knownPath landingCables
landingNote landingRadius landingUrl landingVisible lastHopOf latencyText layerKey layersFromJson layersOpen
layersToJson legendShown lerpRot linkPull liveHitAllowed loadingBanner locSource macChange makerHtml makerNote
mergeSeries nearLL nearbyOf networkKind nodeAt nodeRoles nodeSummary orderBadges orgClusters orgOf packetPath
paneHeaderHtml paneHeaderParts panelHtml parseAsnQuery parseIpQuery parseSearch pctText peerNetworks pingSummary
pingText placeLinkHtml placeMembers placeOrder placeQuery placeRoutes placeTip portChips protoBadges protoBreakdown protoCategory protoColor protoName
protoNames protoSplit ratchetMax rateBetween rateOf rateText ringPush routeFog routeGroupAt routeGroups routeHops
routeHostOk routeInk routeRows routeSegs routeTree routesNear runDiff runRtt runStats searchGroups sectionOpen
seenOrder segDist segKey segmentDeltas segmentFloor segmentListCut segmentRoutes segmentTraffic setSectionOpen shareSplit shareText sharedStretch
shortSource slantGap sortBySeen sparkAt sparkPoints sparkTip statSnapshot statText stretchEnds stretchFacts
suggestIssue suggestKey suggestUrl sumRates tagOrgs talkerRows talkerText textRank timePoints timeX toggleLayer topN
traceEnter traceFailure traceFit traceHistoryAdd traceHopTipHtml traceHost traceLastTtl traceMethodNote traceRestore
traceRows traceSave traceSegStyle traceSummary traceSuspect traceTarget traceViewport treeFind trimToLand trunkEdges
trunkStyle ttlText unflipFeature useLoaded viaIsp voteWhen wanSpot winSize zs
`.trim().split(/\s+/);

test('lib.js exports exactly the pinned names', () => {
  assert.deepEqual(Object.keys(require('../../pewpew/static/lib.js')).sort(), EXPORTS);
});
