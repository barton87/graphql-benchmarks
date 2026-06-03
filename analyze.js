#!/usr/bin/env node

const fs = require("node:fs")
const path = require("node:path")
const { execFileSync } = require("node:child_process")

const FORMATTED_SERVER_NAMES = {
  tailcall: "Tailcall",
  gqlgen: "Gqlgen",
  apollo: "Apollo GraphQL",
  netflixdgs: "Netflix DGS",
  caliban: "Caliban",
  async_graphql: "async-graphql",
  hasura: "Hasura",
  graphql_jit: "GraphQL JIT",
}

const SERVERS = [
  "apollo",
  "caliban",
  "netflixdgs",
  "gqlgen",
  "tailcall",
  "async_graphql",
  "hasura",
  "graphql_jit",
]

const QUERIES = {
  1: "`{ posts { id userId title user { id name email }}}`",
  2: "`{ posts { title }}`",
  3: "`{ greet }`",
}

const RUNS_PER_SERVER = 3
const EXPECTED_RESULT_FILE_COUNT = SERVERS.length * RUNS_PER_SERVER

function parseNumericValue(value) {
  const normalized = value.replace(/,/g, "")
  const match = normalized.match(/-?\d+(?:\.\d+)?/)

  if (!match) {
    throw new Error(`Unable to parse numeric benchmark value from "${value}"`)
  }

  return Number.parseFloat(match[0])
}

function extractMetric(file, metric) {
  const contents = fs.readFileSync(file, "utf8")
  const line = contents
    .split(/\r?\n/)
    .find((candidate) => candidate.trim().startsWith(metric))

  if (!line) {
    throw new Error(`Could not find "${metric}" in ${file}`)
  }

  const value = line.slice(metric.length).trim().replace(/^:/, "").trim()
  return parseNumericValue(value)
}

function average(values) {
  if (values.length === 0) {
    throw new Error("Cannot average an empty value list")
  }

  return values.reduce((sum, value) => sum + value, 0) / values.length
}

function detectBenchmark(files) {
  const firstFile = path.basename(files[0])

  if (firstFile.startsWith("bench2")) {
    return 2
  }

  if (firstFile.startsWith("bench3")) {
    return 3
  }

  return 1
}

function calculateAverages(resultFiles) {
  const avgReqSecs = {}
  const avgLatencies = {}

  SERVERS.forEach((server, serverIndex) => {
    const startIndex = serverIndex * RUNS_PER_SERVER
    const files = resultFiles.slice(startIndex, startIndex + RUNS_PER_SERVER)

    const reqSecValues = files.map((file) => extractMetric(file, "Requests/sec"))
    const latencyValues = files.map((file) => extractMetric(file, "Latency"))

    avgReqSecs[server] = average(reqSecValues)
    avgLatencies[server] = average(latencyValues)
  })

  return { avgReqSecs, avgLatencies }
}

function writeDataFile(file, data) {
  const rows = ["Server Value"]

  SERVERS.forEach((server) => {
    rows.push(`${server} ${data[server]}`)
  })

  fs.writeFileSync(file, `${rows.join("\n")}\n`)
}

function generateGnuplotScript({
  reqSecData,
  latencyData,
  reqSecHistogramFile,
  latencyHistogramFile,
}) {
  return `
set term pngcairo size 1280,720 enhanced font "Courier,12"
set style data histograms
set style histogram cluster gap 1
set style fill solid border -1
set xtics rotate by -45
set boxwidth 0.9
set key outside right top

set output "${reqSecHistogramFile}"
set title "Requests/Sec"
stats "${reqSecData}" using 2 nooutput
set yrange [0:STATS_max*1.2]
plot "${reqSecData}" using 2:xtic(1) title "Req/Sec"

set output "${latencyHistogramFile}"
set title "Latency (in ms)"
stats "${latencyData}" using 2 nooutput
set yrange [0:STATS_max*1.2]
plot "${latencyData}" using 2:xtic(1) title "Latency"
`
}

function generateHistograms(benchmark) {
  const reqSecData = "/tmp/reqSec.dat"
  const latencyData = "/tmp/latency.dat"
  const reqSecHistogramFile = `req_sec_histogram${benchmark}.png`
  const latencyHistogramFile = `latency_histogram${benchmark}.png`
  const gnuplotScript = "/tmp/graphql-benchmarks-gnuplot-script.gp"

  fs.writeFileSync(
    gnuplotScript,
    generateGnuplotScript({
      reqSecData,
      latencyData,
      reqSecHistogramFile,
      latencyHistogramFile,
    }),
  )

  execFileSync("gnuplot", [gnuplotScript], { stdio: "inherit" })

  fs.mkdirSync("assets", { recursive: true })
  fs.renameSync(reqSecHistogramFile, path.join("assets", reqSecHistogramFile))
  fs.renameSync(latencyHistogramFile, path.join("assets", latencyHistogramFile))
}

function formatNumber(value) {
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value)
}

function generateResultsTable(avgReqSecs, avgLatencies, benchmark) {
  const sortedServers = [...SERVERS].sort(
    (left, right) => avgReqSecs[right] - avgReqSecs[left],
  )
  const baselineServer = sortedServers[sortedServers.length - 1]
  const baselineReqSecs = avgReqSecs[baselineServer]
  const lines = []

  console.log(`Sorted servers: ${sortedServers.join(" ")}`)

  if (benchmark === 1) {
    lines.push("<!-- PERFORMANCE_RESULTS_START -->")
    lines.push("")
    lines.push("| Query | Server | Requests/sec | Latency (ms) | Relative |")
    lines.push("|-------:|--------:|--------------:|--------------:|---------:|")
  }

  lines.push(`| ${benchmark} | ${QUERIES[benchmark]} |`)

  sortedServers.forEach((server) => {
    const relativePerformance = (avgReqSecs[server] / baselineReqSecs).toFixed(2)

    lines.push(
      `|| [${FORMATTED_SERVER_NAMES[server]}] | \`${formatNumber(
        avgReqSecs[server],
      )}\` | \`${formatNumber(avgLatencies[server])}\` | \`${relativePerformance}x\` |`,
    )
  })

  if (benchmark === 3) {
    lines.push("")
    lines.push("<!-- PERFORMANCE_RESULTS_END -->")
  }

  return `${lines.join("\n")}\n`
}

function appendResults(resultsTable) {
  fs.appendFileSync("results.md", resultsTable)
}

function updateReadmeFromResults() {
  const results = fs.readFileSync("results.md", "utf8").trimEnd()
  const readme = fs.readFileSync("README.md", "utf8")
  const markerRegex =
    /<!-- PERFORMANCE_RESULTS_START -->[\s\S]*?<!-- PERFORMANCE_RESULTS_END -->/
  const updatedReadme = markerRegex.test(readme)
    ? readme.replace(markerRegex, results)
    : `${readme.trimEnd()}\n\n${results}\n`

  fs.writeFileSync("README.md", updatedReadme)
  console.log(results)
}

function removeResultFiles(files) {
  files.forEach((file) => fs.rmSync(file, { force: true }))
}

function main() {
  const resultFiles = process.argv.slice(2)

  if (resultFiles.length !== EXPECTED_RESULT_FILE_COUNT) {
    throw new Error(
      `Expected ${EXPECTED_RESULT_FILE_COUNT} result files (${RUNS_PER_SERVER} runs for ${SERVERS.length} servers), received ${resultFiles.length}`,
    )
  }

  resultFiles.forEach((file) => {
    if (!fs.existsSync(file)) {
      throw new Error(`Benchmark result file not found: ${file}`)
    }
  })

  const benchmark = detectBenchmark(resultFiles)
  const { avgReqSecs, avgLatencies } = calculateAverages(resultFiles)

  writeDataFile("/tmp/reqSec.dat", avgReqSecs)
  writeDataFile("/tmp/latency.dat", avgLatencies)
  generateHistograms(benchmark)

  const resultsTable = generateResultsTable(avgReqSecs, avgLatencies, benchmark)
  appendResults(resultsTable)

  if (benchmark === 3) {
    updateReadmeFromResults()
  }

  removeResultFiles(resultFiles)
}

main()
