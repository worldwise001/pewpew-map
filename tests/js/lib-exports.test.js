'use strict';
// The names lib.js exports to the tests (and so the helpers the page shares), pinned: splitting lib.js into per-area files must neither
// drop nor add one. A new helper is added here on purpose, in the same commit that exports it.
const test = require('node:test');
const assert = require('node:assert/strict');

const EXPORTS = `
CHART_BUCKET_MS CITY_CAP FIBRE_KM_PER_RTT_MS FOG_W_MAX FOG_W_MIN
GEO_AGREE_KM GEO_GUESS_NOTE HANDOFF_KINDS HEALTH_COLORS HEALTH_ERR_PCT HEALTH_WARN_PCT HEALTH_WINDOWS LABEL_SLANT
LANDING_MIN_K LEGEND_VIEWS LOADING_MAX_S OTHER_FOLD_ABOVE PAL PLACE_VIAS PROBABLE_NOTE RATE_TAU SEARCH_CAP
SELECTED_ROUTE_COLOR SHOW_ISP_HOPS SUGGEST_MAX_BODY TRACE_LAYERS TRUNK_MIN UNLOCATED WINDOW_MS addWan agoShort
airportCodes appChips appName appTotals asnGather asnLinkHtml asnShort asnTarget atPlace backboneEdges backboneStyle barSpan
bucketMeans builtAgo bundleRoutes cableFacts cableUrl cablesNearOf cityAirports cityExchanges cityNeighbours cityQuery commonEnd coordsHtml createPanelNav dataAge
destPkts destRttOf deviceNaming dotNoteTag dotPx easeWidth encSplit endKey endText entryRank fitScale focusDests fogAt
fogDensity fogRanges
fogSpan fogUsageWidth foldTail geoConfNote geoSourceHtml geoSourceInfo geoSpread geoSrcOf geoSummary
geoVoteRows geoVotesNote greatCircleMid groupByAsn groupRouters handoffEvidence handoffKind healthChip healthHtml healthPps
healthRows healthSpark healthTone hideHops hitPx homeQuery hopDotIsGuess hopDotNote hopIsGuess hopIxsOf hopListHtml hopMethodTag
hopMethodTip hopProbable hopRuns hopSourceBadge hopTipHtml hopWhere hopWhereHtml hopsAbout hoverKey ipRank ipToBig isDrawable isPlaced ispEdgeTarget ispLayers
ispLinkAlpha ispLinkKey ispPaths ispRouterGraph ispRoutes ispTree ispTreeSpots ixLinkHtml kmLL knownPath labelAt landingCables
landingNote landingRadius landingUrl landingVisible lastHopOf latencyText layerKey layersFromJson layersOpen
layersToJson legendShown lerpRot linkPull liveHitAllowed loadingBanner locSource macChange makerHtml makerNote
mergeSeries nameHasIp nearLL nearbyOf networkKind nodeAt nodeRoles nodeSummary noteRegion orderBadges orgClusters orgOf packetPath
paneHeaderHtml paneHeaderParts panelHtml parseAsnQuery parseIpQuery parseSearch pctText peerNetworks pickHit pingSummary
pingText placeFull placeLinkHtml placeMark placeMembers placeOrder placeQuery placeRoutes placeText placeTip pointPx portChips protoBadges protoBreakdown protoCategory protoColor protoName
protoNames protoSplit ratchetMax rateBetween rateOf rateText regionAbbr regionOf ringPush routeFog routeGroupAt routeGroups routeHops
routeHostOk routeInk routeRows routeSegs routeTree routerNeighbours routesNear runDiff runRtt runStats searchCities searchGroups sectionOpen
seenOrder segDist segKey segmentDeltas segmentFloor segmentListCut segmentRoutes segmentSides segmentTraffic setSectionOpen shareSplit shareText sharedHostFacts sharedStretch shortHost
shortNet shortSource slantGap sortBySeen sparkAt sparkPoints sparkTip statSnapshot statText stretchEnds stretchFacts
suggestIssue suggestKey suggestUrl sumRates tagOrgs talkerRows talkerText textRank timePoints timeX tipHtml toggleLayer topN topRoutes
traceEnter traceFailure traceFit traceHistoryAdd traceHopTipHtml traceHost traceLastTtl traceMethodNote traceRestore
traceRows traceSave traceSegStyle traceSummary traceSuspect traceTarget traceViewport treeFind trimToLand trunkEdges
ttlText typicalOf unflipFeature useLoaded viaIsp voteWhen wanSpot winSize zs
`.trim().split(/\s+/);

test('lib.js exports exactly the pinned names', () => {
  assert.deepEqual(Object.keys(require('../../pewpew/static/lib.js')).sort(), EXPORTS);
});
