//! A connector that panics when it reads a point whose address says `panic = true`, to check
//! that a panic in a plugin does not take tedge-dot down.

use async_trait::async_trait;
use tedge_dot_sdk::*;

#[derive(Default)]
struct Crashy {
    panics: Vec<String>,
    count: f64,
}

fn factory() -> Box<dyn Connector> {
    Box::<Crashy>::default()
}

tedge_dot_plugin::export_plugin!("crashy-rs", factory);

#[async_trait]
impl Connector for Crashy {
    fn configure(&mut self, config: &ConnectorConfig) -> Result<(), ConfigError> {
        let points = config.devices.iter().flat_map(|d| &d.points);
        self.panics = points
            .filter(|p| p.address["panic"] == serde_json::json!(true))
            .map(|p| p.id.clone())
            .collect();
        Ok(())
    }

    fn capabilities(&self) -> Capabilities {
        Capabilities {
            protocol: "crashy",
            version: env!("CARGO_PKG_VERSION"),
            modes: vec![Mode::Typed],
            datatypes: vec![DataType::Float64],
            point_kinds: vec!["synthetic".into()],
            command_verbs: vec![],
            features: vec!["polling".into()],
            subscribe: false,
        }
    }

    async fn begin_connect(&mut self) -> Result<(), ConnectorError> {
        Ok(())
    }

    async fn connect(&mut self) -> Result<Vec<LinkReport>, ConnectorError> {
        Ok(vec![])
    }

    async fn reconnect(&mut self, device: &DeviceId) -> Result<LinkReport, ConnectorError> {
        Ok(LinkReport::new(device.clone(), LinkStatus::Connected, None))
    }

    async fn read_points(
        &mut self,
        device: &DeviceId,
        points: &[PointRef],
    ) -> Result<Vec<Sample>, ConnectorError> {
        let mut out = Vec::new();
        for p in points {
            if self.panics.contains(&p.id) {
                panic!("reading {} went wrong", p.id);
            }
            self.count += 1.0;
            out.push(Sample {
                ts: time::OffsetDateTime::now_utc(),
                source_ts: None,
                replayed: false,
                device: device.clone(),
                protocol: "crashy",
                point: p.id.clone(),
                mode: p.mode,
                datatype: p.datatype,
                value: Some(Value::Number(self.count)),
                raw: vec![],
                raw_group: 1,
                quality: Quality::Good,
                unit: None,
                addr: serde_json::json!({}),
                seq: None,
                error: None,
                source_value: None,
            });
        }
        Ok(out)
    }

    async fn disconnect(&mut self) -> Result<(), ConnectorError> {
        Ok(())
    }
}
