# Changelog

What each release changed for you, newest first. Each line is a commit's summary, linked to its full description and diff.

## 1.0.3 - 2027-01-01

### Fixes

- When a database has no answer, the Pack leaves the field out of the event. Previously, a later Function could still see its name. ([`65ba329`](https://github.com/internetdata/cribl-plugin/commit/65ba3293caeaf3c290b80934796fba1b4235c13c))

## 1.0.2 - 2026-12-31

### Fixes

- Keep incoming fields out of Cribl lookup results ([`a24e978`](https://github.com/internetdata/cribl-plugin/commit/a24e978cc8cd5db2f061b526307a094260480923))
- Remove stale lookup fields without leaving empty names ([`dcea576`](https://github.com/internetdata/cribl-plugin/commit/dcea576cff3bbc31c2e37cc814cc8340e394b4ac))

## 1.0.1 - 2026-12-31

### Fixes

- An event whose address field holds a list, a number or an object is no longer lost: the first address in it is looked up ([`be4e9ed`](https://github.com/internetdata/cribl-plugin/commit/be4e9ed16113cecdf7d15d863292c5f570d9825d))
- Addresses written with a port, in brackets, or as `::ffff:198.51.100.66` are found ([`be4e9ed`](https://github.com/internetdata/cribl-plugin/commit/be4e9ed16113cecdf7d15d863292c5f570d9825d))
- An update no longer removes a lookup file of your own whose name looks like one of ours, nor ships a colleague's commit whose message begins with "InternetData: " ([`be4e9ed`](https://github.com/internetdata/cribl-plugin/commit/be4e9ed16113cecdf7d15d863292c5f570d9825d))
- An update goes on where a commit landed but its answer got lost. Every later update used to stop there ([`be4e9ed`](https://github.com/internetdata/cribl-plugin/commit/be4e9ed16113cecdf7d15d863292c5f570d9825d))

## 1.0.0 - 2026-12-23

### Features

- Enrich events in Cribl Stream from InternetData's databases ([`d4fce48`](https://github.com/internetdata/cribl-plugin/commit/d4fce48d238c600b54162c71f2e73e6ad657b887))
